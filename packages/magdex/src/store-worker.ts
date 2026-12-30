// The thread that owns the Store: node:sqlite blocks, so the HTTP server and crawler talk to it through messages.
import { parentPort, workerData } from 'node:worker_threads'
import { Store } from './store.ts'

export type Method = 'search' | 'get' | 'unknown' | 'stalest' | 'insert' | 'updateCounts' | 'count' | 'hasTitles' | 'browse' | 'titleCounts' | 'title' | 'latest' | 'titleState' | 'addTitles' | 'titlesFetched' | 'linkTitles' | 'bulk' | 'close'
export interface Request { id: number, method: Method, args: unknown[] }
export type Response = { ready: true } | { id: number, result: unknown } | { id: number, error: string }

if (!parentPort) throw new Error('store-worker.ts runs as a worker thread')
const port = parentPort
const { path, cacheMb } = workerData as { path: string, cacheMb: number }
// A failure to open is left uncaught: it reaches the parent as the worker's error.
const store = new Store(path, cacheMb)

const send = (response: Response): void => port.postMessage(response)

port.on('message', ({ id, method, args }: Request) => {
  try {
    send({ id, result: (store[method] as (...args: unknown[]) => unknown).apply(store, args) })
    if (method === 'close') port.close()
  } catch (error) {
    send({ id, error: error instanceof Error ? error.message : String(error) })
  }
})
send({ ready: true })
