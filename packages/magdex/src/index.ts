// The library's public API: an index that fills itself from the DHT. Nothing here speaks HTTP or reads the environment.
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { banned, classify, refine } from './classify.ts'
import { startCrawler } from './crawler.ts'
import type { CrawlerStats } from './crawler.ts'
import { importFiles, importTsv } from './import.ts'
import { openIndex } from './index-client.ts'
import { Store } from './store.ts'
import { now } from './types.ts'
import { contentsOf, searchable } from './text.ts'
import type { Found, Hash, NewTorrent, SearchPage, SearchQuery, Torrent } from './types.ts'
import { createWriter } from './writer.ts'

export type { Contents, Hash, SearchPage, SearchQuery, Swarm, Torrent } from './types.ts'

export interface MagdexOptions {
  /** Created when missing; holds index.db. */
  dataDir: string
  /** SQLite's page cache. The operating system caches the file too, so a larger one mostly saves copying. */
  cacheMb?: number
  /** False only answers searches. */
  crawl?: boolean
  packetsPerSecond?: number
}

export interface MagdexStatus {
  torrents: number
  /** Null when not crawling. `blocked`: torrents refused by the safety filter. */
  crawler: (CrawlerStats & { blocked: number }) | null
}

export interface Magdex {
  search: (q: SearchQuery) => Promise<SearchPage>
  get: (hash: Hash) => Promise<Torrent | null>
  status: () => Promise<MagdexStatus>
  /** Counts the seeders of these again, in the background. */
  refresh: (hashes: Hash[]) => void
  /** Rejects when the index or the crawler stops working. */
  failed: Promise<never>
  /** Writes what was found and stops everything. */
  close: () => Promise<void>
}

const toTorrent = (item: Extract<Found, { type: 'torrent' }>): NewTorrent => ({
  hash: item.hash,
  name: item.name,
  size: item.files.reduce((sum, file) => sum + file.size, 0),
  files: item.files.length,
  category: classify(item.name, item.files),
  swarm: item.swarm,
  added: now(),
  checked: item.swarm ? now() : 0,
  contents: contentsOf(item.files),
  hashV2: item.hashV2,
  paths: searchable(item.files),
})

const indexFile = (dataDir: string): string => {
  mkdirSync(dataDir, { recursive: true })
  return path.join(dataDir, 'index.db')
}

/** Adds a BitMagnet export (import.ts describes it) to the index, which nothing else may have open. Blocks. */
export async function importBitmagnet ({ dataDir, cacheMb = 16 }: Pick<MagdexOptions, 'dataDir' | 'cacheMb'>, input: AsyncIterable<Buffer>): Promise<{ read: number, added: number, malformed: number }> {
  const store = new Store(indexFile(dataDir), cacheMb)
  try {
    return await importTsv(store, input, refine)
  } finally {
    store.close()
  }
}

/** Adds the file names of torrents already in the index, from BitMagnet's `torrent_files` (import.ts describes it). Blocks. */
export async function importBitmagnetFiles ({ dataDir, cacheMb = 16 }: Pick<MagdexOptions, 'dataDir' | 'cacheMb'>, input: AsyncIterable<Buffer>): Promise<{ read: number, torrents: number, malformed: number }> {
  const store = new Store(indexFile(dataDir), cacheMb)
  try {
    return await importFiles(store, input, banned)
  } finally {
    store.close()
  }
}

export async function openMagdex ({ dataDir, cacheMb = 8, crawl = true, packetsPerSecond = 150 }: MagdexOptions): Promise<Magdex> {
  const index = await openIndex(indexFile(dataDir), cacheMb)
  const writer = createWriter(index)
  let blocked = 0
  const crawler = crawl
    ? startCrawler({
      packetsPerSecond,
      unknown: async hashes => await index.unknown(hashes),
      async found (item) {
        if (item.type === 'counts') await writer.add({ hash: item.hash, swarm: item.swarm })
        else if (banned(item.name, item.files)) blocked++
        else await writer.add(toTorrent(item))
      },
    })
    : null

  // `done` also resolves, after a stop, which is no failure
  const crawlerFailed = new Promise<never>((_resolve, reject) => { crawler?.done.catch(reject) })
  const failed = Promise.race([index.failed, writer.failed, crawlerFailed])
  failed.catch(() => {}) // It may fail before anyone listens

  return {
    search: async q => await index.search(q),
    get: async hash => await index.get(hash),
    status: async () => ({ torrents: await index.count(), crawler: crawler && { ...crawler.stats, blocked } }),
    refresh: hashes => crawler?.refresh(hashes),
    failed,
    async close () {
      await crawler?.stop()
      try {
        await writer.close()
      } finally {
        await index.close()
      }
    },
  }
}
