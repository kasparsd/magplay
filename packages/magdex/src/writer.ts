// Collects what the crawler finds and writes it in batches.
import type { IndexClient } from './index-client.ts'
import type { Hash, NewTorrent, Swarm } from './types.ts'

const BATCH = 500

export interface Writer {
  /** Resolves at once, or when the write it filled a batch for is done, which slows the crawler down. */
  add: (item: NewTorrent | { hash: Hash, swarm: Swarm }) => Promise<void>
  /** Rejects when a write fails. */
  failed: Promise<never>
  /** Writes what is left. */
  close: () => Promise<void>
}

export function createWriter (index: Pick<IndexClient, 'insert' | 'updateCounts'>, { everyMs = 5000 }: { everyMs?: number } = {}): Writer {
  let torrents: NewTorrent[] = []
  let counts: Array<{ hash: Hash, swarm: Swarm }> = []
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
    counts = []
    writing = writing.then(async () => {
      if (batch.torrents.length) await index.insert(batch.torrents)
      if (batch.counts.length) await index.updateCounts(batch.counts)
    })
    writing.catch(fail)
    return writing
  }

  return {
    async add (item) {
      if ('name' in item) torrents.push(item)
      else counts.push(item)
      if (torrents.length + counts.length >= BATCH) await write()
      else timer ??= setTimeout(() => { write().catch(() => {}) }, everyMs)
    },
    failed,
    close: write,
  }
}
