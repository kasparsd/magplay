// The built-in DHT index (the magdex package) as one more search source: its lifecycle, the Source adapter,
// and what the status menu and Debug page show. The package is only loaded once the index is turned on,
// and it only runs while the cache folder's disk has the minimum free space.
import fs from 'node:fs/promises'
import path from 'node:path'
import { SOURCE_LIMIT, SourceError, release } from '@magplay/indexers'
import type { Source, TitleBrowser } from '@magplay/indexers'
import { noopLogger } from '@magplay/observability'
import type { Logger } from '@magplay/observability'
import { freeHeadroom } from '@magplay/torrent-engine'
import { BUILT_IN_INDEX } from '@magplay/api-contract'
import type { DebugResource } from '@magplay/api-contract'
import type * as magdex from 'magdex'
import type { Magdex, MagdexActivity } from 'magdex'
import { createMagdexBrowser } from './magdex-browser.ts'
import type { CheckResult } from './status.ts'

export type LoadMagdex = () => Promise<Pick<typeof magdex, 'openMagdex'>>
/** Free and total bytes of the disk the index is on. */
export type ReadDisk = () => Promise<{ free: number, size: number }>

/** Results whose seeders were counted longer ago than this are counted again. */
const STALE_S = 24 * 60 * 60

export interface MagdexService {
  /** Starts or stops the index in the background; turning it off keeps its files. */
  setEnabled: (enabled: boolean) => void
  /** Days between downloads of IMDb's lists for Explore; 0 for none, which leaves Explore to others. */
  setTitles: (everyDays: number) => void
  /** Seconds between saves of what it finds. */
  setSaveInterval: (seconds: number) => void
  /** The search source, or null while off. */
  source: () => Source | null
  /** Its films and series for Explore, or null while either is off. */
  browser: () => TitleBrowser | null
  /** The status check; null while off. */
  check: () => Promise<CheckResult | null>
  /** Explore's status check; null while it isn't filled from here. */
  checkTitles: () => Promise<CheckResult | null>
  resources: () => Promise<DebugResource[]>
  /** What it is doing, cheap enough to ask every second. `working`: opening, or fetching or matching films and series. */
  activity: () => { crawler: MagdexActivity['crawler'], working: boolean }
  /** Stops the index for good, giving up after `closeTimeoutMs` so shutdown is never held up. */
  close: () => Promise<void>
}

/** Newznab ids from Torznab's comma-separated `cat`. */
const categoriesOf = (cat: string | undefined): number[] => (cat ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0)

/** `work`, or the signal's reason once it aborts. */
function abortable<T> (work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason as Error)
    signal.addEventListener('abort', abort, { once: true })
    work.finally(() => signal.removeEventListener('abort', abort)).then(resolve, reject)
  })
}

/** Bytes of the database and its write-ahead log; 0 for what isn't there. */
async function indexBytes (dataDir: string): Promise<number> {
  const sizes = await Promise.all(['index.db', 'index.db-wal'].map(name => fs.stat(path.join(dataDir, name)).then(s => s.size, () => 0)))
  return sizes[0]! + sizes[1]!
}

export interface MagdexOptions {
  dataDir: string
  load?: LoadMagdex
  /** The index runs only with at least this much free; 0 to not check. */
  minFreeBytes?: () => number
  readDisk?: ReadDisk
  logger?: Logger
  /** Called when what the status check reports has changed. */
  onChange?: () => void
  closeTimeoutMs?: number
}

export function createMagdexService ({
  dataDir,
  load = async () => await import('magdex'),
  minFreeBytes = () => 0,
  // The parent: the index's own folder doesn't exist before it first opens
  readDisk = async () => {
    const stat = await fs.statfs(path.dirname(dataDir))
    return { free: stat.bavail * stat.bsize, size: stat.blocks * stat.bsize }
  },
  logger = noopLogger,
  onChange = () => {},
  closeTimeoutMs = 5000,
}: MagdexOptions): MagdexService {
  let wanted = false
  let titlesEveryDays = 0
  let saveIntervalS = 60
  let closed = false
  let running: Magdex | null = null
  let failure: string | null = null
  let toggles = 0
  let lowSpace = false
  let recheck: NodeJS.Timeout | undefined
  // Every start and stop runs in turn, so there is never more than one index open
  let queue = Promise.resolve()

  async function stop (): Promise<void> {
    const index = running
    if (!index) return
    running = null
    try {
      await index.close()
      logger.info('magdex.stopped')
    } catch (err) {
      logger.error('magdex.close.failed', { err })
    }
  }

  async function failed (err: unknown): Promise<void> {
    failure = err instanceof Error ? err.message : String(err)
    logger.error('magdex.failed', { err })
    await stop()
    onChange()
  }

  const noSpace = (): string => `Not enough free disk space: the built-in index runs only with at least ${+(minFreeBytes() / 1024 ** 3).toFixed(2)} GB free.`

  /** A reading that fails changes nothing. */
  async function checkSpace (): Promise<void> {
    const min = minFreeBytes()
    const disk = min > 0 ? await readDisk().catch(() => null) : null
    if (min > 0 && !disk) return
    // Once stopped, wait for the headroom torrent eviction restores, so it doesn't flap
    const low = !!disk && disk.free < min + (lowSpace ? freeHeadroom(disk.size) : 0)
    if (low === lowSpace) return
    lowSpace = low
    logger[low ? 'warn' : 'info'](low ? 'magdex.paused' : 'magdex.resumed')
    onChange()
  }

  /** Brings the index to what is wanted now. A failed one stays failed until it is toggled again. */
  async function apply (): Promise<void> {
    if (!wanted) return await stop()
    if (failure) return
    await checkSpace()
    if (lowSpace) return await stop()
    if (running) return
    try {
      const { openMagdex } = await load()
      if (!wanted) return
      const index = await openMagdex({ dataDir })
      index.setTitles(titlesEveryDays)
      index.setSaveInterval(saveIntervalS)
      running = index
      index.failed.catch((err: unknown) => { queue = queue.then(async () => { if (running === index) await failed(err) }) })
      logger.info('magdex.started')
      onChange()
    } catch (err) {
      await failed(err)
    }
  }

  function ready (): Magdex {
    if (wanted && running) return running
    throw new SourceError(failure ? `failed: ${failure}` : lowSpace ? noSpace() : 'still starting')
  }

  const source: Source = {
    name: BUILT_IN_INDEX,
    async search (q, { cat, signal }) {
      signal.throwIfAborted()
      const index = ready()
      const { items } = await abortable(index.search({ text: q, categories: categoriesOf(cat), sort: 'seeders', limit: SOURCE_LIMIT, offset: 0 }), signal)
      const before = Date.now() / 1000 - STALE_S
      const stale = items.filter(t => t.checked < before).map(t => t.hash)
      if (stale.length) index.refresh(stale)
      // The torrent engine can't play v2-only torrents
      return items.filter(t => !t.hashV2).flatMap(t => release({ title: t.name, infoHash: t.hash, size: t.size, seeders: t.swarm?.seeders }, BUILT_IN_INDEX) ?? [])
    },
    check: () => new Promise(resolve => { ready(); resolve() }),
  }

  // A source's errors are shown with its name; Explore's stand alone
  const browser = createMagdexBrowser(() => {
    try {
      return ready()
    } catch (err) {
      throw new SourceError(`${BUILT_IN_INDEX}: ${(err as Error).message}`)
    }
  })

  return {
    setEnabled (enabled) {
      if (closed || enabled === wanted) return
      wanted = enabled
      failure = null
      lowSpace = false
      clearInterval(recheck)
      if (enabled) recheck = setInterval(() => { queue = queue.then(apply) }, 60_000).unref()
      const toggle = ++toggles
      queue = queue.then(async () => {
        if (toggle !== toggles) return // a later toggle decides
        failure = null // one from a start that was still under way when this was toggled
        await apply()
      })
      onChange()
    },
    setTitles (everyDays) {
      titlesEveryDays = everyDays
      running?.setTitles(everyDays)
      onChange()
    },
    setSaveInterval (seconds) {
      saveIntervalS = seconds
      running?.setSaveInterval(seconds)
    },
    source: () => wanted ? source : null,
    browser: () => wanted && titlesEveryDays ? browser : null,
    async checkTitles () {
      if (!wanted || !titlesEveryDays) return null
      // Why it isn't running is the index's own check to say
      const titles = running && (await running.status()).titles
      if (!titles) return { level: 'unknown', value: 'Waiting for the built-in index' }
      if (titles.error) return { level: 'warn', value: 'Download failed', message: `IMDb's list of films and series couldn't be fetched: ${titles.error}. It is tried again within the hour.` }
      if (!titles.known) return { level: 'ok', value: 'Fetching films and series' }
      if (titles.matched < 1) return { level: 'ok', value: `Looking for films and series: ${Math.floor(titles.matched * 100)}%` }
      return { level: 'ok', value: 'Built-in index' }
    },
    async check () {
      if (!wanted) return null
      if (failure) return { level: 'error', value: 'Failed', message: failure, action: { label: 'Open Sources', href: '/settings#sources' } }
      if (lowSpace) return { level: 'warn', value: 'Paused', message: noSpace(), action: { label: 'Open Storage', href: '/settings#storage' } }
      if (!running) return { level: 'unknown', value: 'Starting' }
      const { torrents } = await running.status()
      return { level: 'ok', value: `${torrents.toLocaleString('en-US')} ${torrents === 1 ? 'torrent' : 'torrents'}` }
    },
    async resources () {
      if (!wanted) return []
      const size: DebugResource = { id: 'magdexSize', label: 'Built-in index size', used: await indexBytes(dataDir), limit: 0, unit: 'bytes' }
      // The index may stop while it is asked; the Debug page then goes without its counts
      const status = await running?.status().catch(() => null)
      if (!status) return [size]
      return [
        size,
        { id: 'magdexTorrents', label: 'Built-in index torrents', used: status.torrents, limit: 0 },
        ...(status.crawler ? [{ id: 'magdexFetched', label: 'Built-in index found since start', used: status.crawler.fetched, limit: 0 }] : []),
      ]
    },
    activity () {
      const now = running?.activity()
      return { crawler: now?.crawler ?? null, working: now ? now.titles : wanted && !failure && !lowSpace }
    },
    async close () {
      closed = true
      wanted = false
      clearInterval(recheck)
      queue = queue.then(apply)
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<'late'>(resolve => { timer = setTimeout(resolve, closeTimeoutMs, 'late') })
      if (await Promise.race([queue, late]) === 'late') logger.warn('magdex.close.timeout')
      clearTimeout(timer)
    },
  }
}
