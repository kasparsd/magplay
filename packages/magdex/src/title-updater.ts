// Keeps the index's films and series up to date: fetches IMDb's files every so often, then finds the title of every torrent
// that has none. Both go on in the background, in short steps, so searches are answered in between.
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import type { ImdbTitle } from 'title-matcher'
import type { IndexClient } from './index-client.ts'
import { now } from './types.ts'

const DAY_S = 24 * 60 * 60
const RETRY_MS = 60 * 60 * 1000
/** Matching works this long at a time and then rests as long, so a search never waits much. */
const LINK_MS = 50
const resourceLimits = { maxYoungGenerationSizeMb: 16, maxOldGenerationSizeMb: 96 }

export interface TitleStatus {
  /** Titles known; 0 until IMDb's files were first read. */
  known: number
  /** Share of torrents already matched to them, up to 1. */
  matched: number
  /** Why IMDb's files couldn't be read the last time; tried again within the hour. */
  error: string | null
}

export interface TitleUpdater {
  status: () => TitleStatus
  /** Whether it is fetching or matching now, which takes up to about half a core. */
  working: () => boolean
  stop: () => Promise<void>
}

type Index = Pick<IndexClient, 'titleState' | 'addTitles' | 'titlesFetched' | 'linkTitles' | 'count'>

/** `url` is the folder IMDb's files are in. `everyDays` is asked every hour, so a new answer needs no restart. */
export function startTitleUpdater (index: Index, url: string, everyDays: () => number): TitleUpdater {
  const stopping = new AbortController()
  const { signal } = stopping
  const status: TitleStatus = { known: 0, matched: 0, error: null }
  let working = false

  async function load (): Promise<void> {
    signal.throwIfAborted() // A signal already aborted never fires the listener below
    const worker = new Worker(new URL('./title-worker.ts', import.meta.url), { workerData: { url }, resourceLimits })
    const stop = (): void => { worker.terminate().catch(() => {}) }
    signal.addEventListener('abort', stop, { once: true })
    let titles = 0
    try {
      await new Promise<void>((resolve, reject) => {
        worker.on('message', (batch: ImdbTitle[]) => {
          index.addTitles(batch).then(() => {
            titles += batch.length
            worker.postMessage('stored')
          }).catch(reject)
        })
        worker.on('error', reject)
        worker.on('exit', () => resolve())
      })
      signal.throwIfAborted()
      if (!titles) throw new Error('IMDb\'s files have no titles')
      await index.titlesFetched(now())
    } finally {
      signal.removeEventListener('abort', stop)
      await worker.terminate()
    }
  }

  async function link (): Promise<void> {
    for (;;) {
      signal.throwIfAborted()
      const state = await index.linkTitles(LINK_MS)
      if (!state) return
      status.known = state.count
      status.matched = state.linked === null ? 1 : state.linked / Math.max(1, await index.count())
      if (state.linked === null) return
      await sleep(LINK_MS, undefined, { signal })
    }
  }

  async function run (): Promise<void> {
    for (;;) {
      working = true
      try {
        const state = await index.titleState()
        if (!state || now() - state.fetched > everyDays() * DAY_S) await load()
        status.error = null
      } catch (error) {
        if (signal.aborted) return
        status.error = error instanceof Error ? error.message : String(error)
      }
      // A failed refresh leaves the titles there are, so matching goes on.
      await link()
      working = false
      await sleep(RETRY_MS, undefined, { signal, ref: false })
    }
  }

  // Once stopped, what was under way fails. A broken index is reported by the index itself.
  const done = run().catch((error: unknown) => { if (!signal.aborted) status.error = error instanceof Error ? error.message : String(error) }).finally(() => { working = false })
  return {
    status: () => ({ ...status }),
    working: () => working,
    async stop () {
      stopping.abort()
      await done
    },
  }
}
