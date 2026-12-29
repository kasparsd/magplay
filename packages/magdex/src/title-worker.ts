// Fetches and reads IMDb's files on a thread of its own: it takes a while, and the main thread serves requests. Titles
// are sent on in batches, each after the one before it was stored. Nothing is written to disk.
import { once } from 'node:events'
import { parentPort, workerData } from 'node:worker_threads'
import { IMDB_FILES, imdbFile, readImdb } from 'title-matcher'
import type { ImdbFile, ImdbTitle } from 'title-matcher'

const BATCH = 500

if (!parentPort) throw new Error('title-worker.ts runs as a worker thread')
const port = parentPort
const { url } = workerData as { url: string }

async function open (file: ImdbFile): Promise<AsyncIterable<Uint8Array>> {
  const response = await fetch(new URL(imdbFile(file), url))
  if (!response.ok || !response.body) throw new Error(`${response.url} answered ${response.status}`)
  return response.body
}

async function send (batch: ImdbTitle[]): Promise<void> {
  const stored = once(port, 'message')
  port.postMessage(batch)
  await stored
}

const [basics, ratings, akas] = await Promise.all(IMDB_FILES.map(open)) as [AsyncIterable<Uint8Array>, AsyncIterable<Uint8Array>, AsyncIterable<Uint8Array>]
let batch: ImdbTitle[] = []
for await (const title of readImdb({ basics, ratings, akas }, new Date().getUTCFullYear())) {
  if (batch.push(title) < BATCH) continue
  await send(batch)
  batch = []
}
if (batch.length) await send(batch)
port.close()
