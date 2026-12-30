// Collects what the crawler finds and writes it in batches: torrents saved together change many of the same pages, so fewer batches
// write less to the disk (docs/checkpoints/2026-12-30-magdex-save-interval.md).
import type { IndexClient } from './index-client.ts'
import type { Count, Hash, NewTorrent } from './types.ts'

/** Written at once when this many wait, which bounds the memory they take whatever the interval. */
const BATCH = 500
/** The same for the characters in their names and paths, as a few torrents can have megabytes. 2,000 usual ones have about 3 million. */
const MAX_CHARS = 8_000_000

export interface Writer {
  /** Resolves at once, or when the write it filled a batch for is done, which slows the crawler down. */
  add: (item: NewTorrent | { hash: Hash, swarm: Count }) => Promise<void>
  /** Whether this torrent's new count is still waiting to be written. */
  hasCount: (hash: Hash) => boolean
  /** Torrents that the index didn't have yet, of those written so far. */
  added: () => number
  /** Changes how long finds wait. Those that wait now are written. */
  setInterval: (everyMs: number) => void
  /** Rejects when a write fails. */
  failed: Promise<never>
  /** Writes what is left. */
  close: () => Promise<void>
}

export function createWriter (index: Pick<IndexClient, 'insert' | 'updateCounts'>, everyMs: number, batchSize = BATCH): Writer {
  let torrents: NewTorrent[] = []
  let counts = new Map<Hash, Count>()
  let chars = 0
  let added = 0
  let timer: NodeJS.Timeout | undefined
  let writing = Promise.resolve()
  let fail!: (err: unknown) => void
  const failed = new Promise<never>((_resolve, reject) => { fail = reject })
  failed.catch(() => {}) // It may fail before anyone listens

  const write = (): Promise<void> => {
    clearTimeout(timer)
    timer = undefined
    const batch = { torrents, counts }
    torrents = []
    counts = new Map()
    chars = 0
    writing = writing.then(async () => {
      if (batch.torrents.length) {
        const saved = await index.insert(batch.torrents)
        added += saved
      }
      if (batch.counts.size) await index.updateCounts(Array.from(batch.counts, ([hash, swarm]) => ({ hash, swarm })))
    })
    writing.catch(fail)
    return writing
  }

  return {
    async add (item) {
      if ('name' in item) {
        torrents.push(item)
        chars += (item.paths ?? []).reduce((sum, path) => sum + path.length, item.name.length)
      } else {
        counts.set(item.hash, item.swarm)
      }
      if (torrents.length + counts.size >= batchSize || chars >= MAX_CHARS) await write()
      else timer ??= setTimeout(() => { write().catch(() => {}) }, everyMs)
    },
    hasCount: hash => counts.has(hash),
    added: () => added,
    setInterval (ms) {
      everyMs = ms
      if (timer) write().catch(() => {})
    },
    failed,
    close: write,
  }
}
