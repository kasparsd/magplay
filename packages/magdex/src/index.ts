// The library's public API: an index that fills itself from the DHT. Nothing here speaks HTTP or reads the environment.
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { banned, classify, refine } from './classify.ts'
import { startCrawler } from './crawler.ts'
import type { CrawlerOptions, CrawlerStats, Testing } from './crawler.ts'
import { importFiles, importTsv } from './import.ts'
import { IMDB_URL } from 'title-matcher'
import { openIndex } from './index-client.ts'
import { mergeInto, openSource } from './merge.ts'
import type { MergeResult } from './merge.ts'
import { Store } from './store.ts'
import { now } from './types.ts'
import { contentsOf, searchable } from './text.ts'
import { startTitleUpdater } from './title-updater.ts'
import type { TitleStatus, TitleUpdater } from './title-updater.ts'
import type { BrowseQuery, Found, Hash, NewTorrent, SearchPage, SearchQuery, Title, TitleCounts, TitleFilter, TitlePage, Torrent } from './types.ts'
import { createWriter } from './writer.ts'

export type { MergeResult } from './merge.ts'
export type { TitleStatus } from './title-updater.ts'
export type { BrowseQuery, Contents, Hash, SearchPage, SearchQuery, Swarm, Title, TitleCounts, TitleFilter, TitlePage, Torrent } from './types.ts'

export interface MagdexOptions {
  /** Created when missing; holds index.db. */
  dataDir: string
  /** SQLite's page cache. The operating system caches the file too, so a larger one mostly saves copying. */
  cacheMb?: number
  /** False only answers searches. */
  crawl?: boolean
  /** Peers asked for a torrent's metadata at once, each at another IP address. The crawler's other limits follow it. */
  connections?: number
  /** UDP queries; 2.5 for each connection unless given. */
  packetsPerSecond?: number
  /** For filling an index fast: saves 2,000 torrents or 5 minutes of them at once, unless `saveIntervalS` is given, and counts none again on
   * its own. */
  bulk?: boolean
  /** Finds are saved together this often; 60 by default. Longer writes less to the disk; they can't be searched until then, and a crash loses them. */
  saveIntervalS?: number
  /** Fetches the films and series of IMDb's files again after this many days, for `browse` and the others; 0, the default,
   * never does. They are for personal, non-commercial use. */
  titlesEveryDays?: number
  /** The folder they are in, when it isn't IMDb's. */
  titlesUrl?: string
}

export interface MagdexStatus {
  torrents: number
  /** Null when not crawling. `added`: torrents saved that the index didn't have; those that wait to be saved aren't in it yet.
   * `blocked`: torrents refused by the safety filter. */
  crawler: (CrawlerStats & { added: number, blocked: number }) | null
  /** Null while titles aren't fetched. */
  titles: TitleStatus | null
}

/** What the index has been doing, from counters in memory. */
export interface MagdexActivity {
  /** Counted since the crawler started; null when not crawling. */
  crawler: MagdexStatus['crawler']
  /** Whether films and series are being fetched or matched now. */
  titles: boolean
}

export interface Magdex {
  search: (q: SearchQuery) => Promise<SearchPage>
  get: (hash: Hash) => Promise<Torrent | null>
  status: () => Promise<MagdexStatus>
  /** Cheap enough to ask every second. After `close()` it has the final counts. */
  activity: () => MagdexActivity
  /** Whether any torrent is known to be a film or series, so there is something to browse. */
  hasTitles: () => Promise<boolean>
  /** A page of films or series that have releases. */
  browse: (q: BrowseQuery) => Promise<TitlePage>
  /** How many titles each genre, year and resolution has under the other filters. */
  titleCounts: (filter: TitleFilter) => Promise<TitleCounts>
  /** A title with its `limit` most seeded releases; null when it isn't known. */
  title: (imdb: string, limit: number) => Promise<{ title: Title, releases: Torrent[] } | null>
  /** The newest torrents of a Newznab category, each with its title when known. */
  latest: (category: number, limit: number) => Promise<Array<{ torrent: Torrent, title: Title | null }>>
  /** Changes `titlesEveryDays`. 0 stops fetching and matching, and keeps the titles there are. */
  setTitles: (everyDays: number) => void
  /** Changes `saveIntervalS`. */
  setSaveInterval: (seconds: number) => void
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

/**
 * Adds another index, the file at `source`, to this one, which nothing else may have open. `source` is only read. Blocks. `onProgress` gets
 * the torrents read so far; the first with file names that are new here takes a while.
 */
export async function mergeIndex ({ dataDir, cacheMb = 16 }: Pick<MagdexOptions, 'dataDir' | 'cacheMb'>, source: string, onProgress?: (read: number, total: number) => void): Promise<MergeResult> {
  const target = path.join(dataDir, 'index.db')
  const from = openSource(source, target, cacheMb)
  try {
    // A new index would hide that the folder is the wrong one.
    if (!existsSync(target)) throw new Error(`there is no index to merge into at ${target}; to start one there, copy ${source} to it`)
    const store = new Store(target, cacheMb)
    try {
      return await mergeInto(store, from, onProgress)
    } finally {
      store.close()
    }
  } finally {
    from.close()
  }
}

/** Seconds after which a torrent that is seen again is counted again. */
const RECOUNT_AFTER = 30 * 24 * 3600
/** Torrents saved at once with `bulk`. */
const BULK_BATCH = 2000

/** The second argument is for tests only, which crawl fake nodes. */
export async function openMagdex (
  { dataDir, cacheMb = 8, crawl = true, connections = 60, packetsPerSecond, bulk = false, saveIntervalS = bulk ? 300 : 60, titlesEveryDays = 0, titlesUrl = IMDB_URL }: MagdexOptions,
  { bootstrap, ...testing }: Testing & Pick<CrawlerOptions, 'bootstrap'> = {}
): Promise<Magdex> {
  const index = await openIndex(indexFile(dataDir), cacheMb)
  if (bulk) await index.bulk()
  const writer = createWriter(index, saveIntervalS * 1000, bulk ? BULK_BATCH : undefined)
  let blocked = 0
  const crawler = crawl
    ? startCrawler({
      connections,
      packetsPerSecond,
      bootstrap,
      unknown: async hashes => await index.unknown(hashes),
      stalest: bulk ? undefined : async hashes => await index.stalest(hashes, now() - RECOUNT_AFTER),
      async found (item) {
        if (item.type === 'counts') await writer.add({ hash: item.hash, swarm: item.swarm })
        else if (banned(item.name, item.files)) blocked++
        else await writer.add(toTorrent(item))
      },
    }, testing)
    : null

  let everyDays = 0
  let updater: TitleUpdater | null = null
  let updaterStopped = Promise.resolve()
  function setTitles (days: number): void {
    everyDays = days
    if (days && !updater) updater = startTitleUpdater(index, titlesUrl, () => everyDays)
    if (days || !updater) return
    const stopped = updater.stop()
    updater = null
    updaterStopped = updaterStopped.then(async () => await stopped)
  }
  setTitles(titlesEveryDays)

  // `done` also resolves, after a stop, which is no failure
  const crawlerFailed = new Promise<never>((_resolve, reject) => { crawler?.done.catch(reject) })
  const failed = Promise.race([index.failed, writer.failed, crawlerFailed])
  failed.catch(() => {}) // It may fail before anyone listens

  const crawled = (): MagdexStatus['crawler'] => crawler && { ...crawler.stats, added: writer.added(), blocked }

  return {
    search: async q => await index.search(q),
    get: async hash => await index.get(hash),
    status: async () => ({ torrents: await index.count(), crawler: crawled(), titles: updater && updater.status() }),
    activity: () => ({ crawler: crawled(), titles: updater?.working() ?? false }),
    hasTitles: async () => await index.hasTitles(),
    browse: async q => await index.browse(q),
    titleCounts: async filter => await index.titleCounts(filter),
    title: async (imdb, limit) => await index.title(imdb, limit),
    latest: async (category, limit) => await index.latest(category, limit),
    setTitles,
    setSaveInterval: seconds => writer.setInterval(seconds * 1000),
    // One counted since the last save still looks old in the index
    refresh: hashes => crawler?.refresh(hashes.filter(hash => !writer.hasCount(hash))),
    failed,
    async close () {
      setTitles(0)
      await Promise.all([crawler?.stop(), updaterStopped])
      try {
        await writer.close()
      } finally {
        await index.close()
      }
    },
  }
}
