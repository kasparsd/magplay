// The Store as seen from the main thread: every call is a message to the worker that owns it (store-worker.ts).
import { Worker } from 'node:worker_threads'
import type { Method, Request, Response } from './store-worker.ts'
import type { Store } from './store.ts'

type Calls = {
  [M in Exclude<Method, 'close'>]: (...args: Parameters<Store[M]>) => Promise<ReturnType<Store[M]>>
}

export interface IndexClient extends Calls {
  /** Rejects when the worker dies; all calls reject from then on. */
  failed: Promise<never>
  /** Finishes the queued calls, closes the database and ends the worker. */
  close: () => Promise<void>
}

// Under 100k inserts, count updates and searches, young generations of 1 to 48 MB and old generations from 12 MB up
// differ by under 15 MB of peak RSS and 15% in time. These keep a heap from growing on a roomy machine; the old one is
// a ceiling, well above what the worker was seen to need, not a reservation. A batch of 2,000 torrents with 128 long file
// names each, far more than they have, took 47 MB. The writer limits how much text a batch holds.
const resourceLimits = { maxYoungGenerationSizeMb: 6, maxOldGenerationSizeMb: 64 }

/** Promise.withResolvers, which the configured TypeScript library lacks. */
function deferred<T> (): { promise: Promise<T>, resolve: (value: T) => void, reject: (error: unknown) => void } {
  let settle!: { resolve: (value: T) => void, reject: (error: unknown) => void }
  const promise = new Promise<T>((resolve, reject) => { settle = { resolve, reject } })
  return { promise, ...settle }
}

export async function openIndex (path: string, cacheMb: number): Promise<IndexClient> {
  const worker = new Worker(new URL('./store-worker.ts', import.meta.url), { workerData: { path, cacheMb }, resourceLimits })
  const pending = new Map<number, ReturnType<typeof deferred<unknown>>>()
  const opened = deferred<void>()
  const exited = deferred<void>()
  const failed = deferred<never>()
  failed.promise.catch(() => {}) // It may fail before anyone listens
  let nextId = 0
  let cause: unknown
  let dead: Error | undefined
  let closing: Promise<void> | undefined

  worker.on('message', (response: Response) => {
    if ('ready' in response) return opened.resolve(undefined)
    const call = pending.get(response.id)
    pending.delete(response.id)
    if ('error' in response) call?.reject(new Error(response.error))
    else call?.resolve(response.result)
  })
  worker.on('error', error => { cause = error })
  worker.on('exit', code => {
    exited.resolve(undefined)
    // A clean end, even when the answer to `close` arrives together with this event and nobody has seen it yet.
    if (closing && code === 0 && !pending.size) return
    dead = cause instanceof Error ? cause : new Error(`the index worker exited with code ${code}`)
    opened.reject(dead)
    failed.reject(dead)
    for (const call of pending.values()) call.reject(dead)
    pending.clear()
  })
  await opened.promise

  async function send (method: Method, args: unknown[]): Promise<unknown> {
    if (dead) throw dead
    const id = nextId++
    // Throws for arguments that can't be cloned, before anything is left pending.
    worker.postMessage({ id, method, args } satisfies Request)
    const call = deferred<unknown>()
    pending.set(id, call)
    return await call.promise
  }

  const method = <M extends keyof Calls>(name: M): Calls[M] => (async (...args: unknown[]) => {
    if (closing) throw new Error('the index is closed')
    return await send(name, args)
  }) as Calls[M]

  async function shutDown (): Promise<void> {
    if (dead) return
    try {
      await send('close', [])
    } catch (error) {
      await worker.terminate()
      throw error
    }
    await exited.promise
  }

  return {
    search: method('search'),
    get: method('get'),
    unknown: method('unknown'),
    stalest: method('stalest'),
    insert: method('insert'),
    updateCounts: method('updateCounts'),
    count: method('count'),
    hasTitles: method('hasTitles'),
    browse: method('browse'),
    titleCounts: method('titleCounts'),
    title: method('title'),
    latest: method('latest'),
    titleState: method('titleState'),
    addTitles: method('addTitles'),
    titlesFetched: method('titlesFetched'),
    linkTitles: method('linkTitles'),
    bulk: method('bulk'),
    failed: failed.promise,
    close: async () => await (closing ??= shutDown()),
  }
}
