// The server's status checks (sources, Explore, ffmpeg, disk) and the Debug page's numbers.
import fs from 'node:fs/promises'
import { createBitmagnetBrowser, createSource } from '@magplay/indexers'
import type { SourceConfig } from '@magplay/indexers'
import type { HlsSessions, MediaTools } from '@magplay/playback'
import { freeHeadroom } from '@magplay/torrent-engine'
import type { TorrentEngine } from '@magplay/torrent-engine'
import type { DebugInfo, DebugResource, StatusAction } from '@magplay/api-contract'
import { hostName } from '../config.ts'
import type { Config } from '../config.ts'
import type { LogRecord, LogLevel } from '@magplay/api-contract'
import { findBitmagnet } from './explore.ts'
import type { MagdexService } from './magdex.ts'
import type { RuntimeFigures } from './runtime-figures.ts'
import type { CheckResult, StatusRegistry } from './status.ts'

const GB = 1024 ** 3
const formatGb = (n: number): string => `${(n / GB).toFixed(n < 10 * GB ? 2 : 1).replace(/\.?0+$/, '')} GB`
const sourcesAction: StatusAction = { label: 'Open Sources', href: '/settings#sources' }
const storageAction: StatusAction = { label: 'Open Storage', href: '/settings#storage' }

/** One source's health with the given config (saved, or unsaved values from the Test button). */
export async function checkSource (config: SourceConfig, signal: AbortSignal = AbortSignal.timeout(10_000)): Promise<CheckResult> {
  const started = Date.now()
  try {
    await createSource(config).check({ signal })
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    const message = timedOut ? 'Didn’t answer in time.' : err instanceof Error ? err.message : String(err)
    return { level: 'error', value: timedOut ? 'No answer' : 'Failed', message, action: sourcesAction }
  }
  return { level: 'ok', value: `${Date.now() - started} ms` }
}

/** Whether BitMagnet answers at one of these, for the status check and the Test button. */
export async function checkBitmagnet (urls: readonly string[], signal: AbortSignal = AbortSignal.timeout(10_000)): Promise<CheckResult> {
  try {
    if (await findBitmagnet(urls, url => createBitmagnetBrowser({ url }), signal)) return { level: 'ok', value: 'BitMagnet' }
  } catch (err) {
    const timedOut = signal.aborted || (err instanceof Error && err.name === 'TimeoutError')
    return { level: 'error', value: timedOut ? 'No answer' : 'Failed', message: timedOut ? 'BitMagnet didn’t answer in time.' : err instanceof Error ? err.message : String(err), action: sourcesAction }
  }
  return { level: 'warn', value: 'Not found', message: 'Explore needs the built-in index with films and series from IMDb, or BitMagnet’s address.', action: sourcesAction }
}

export interface StatusChecksOptions {
  status: StatusRegistry
  config: () => Config
  engine: TorrentEngine
  media: MediaTools
  hls: HlsSessions
  logs: () => LogRecord[]
  loggingStatus?: () => { level: LogLevel | 'silent', dropped: number }
  version: string
  /** In-memory caches (count used and limit), listed under Debug after the busy slots. */
  caches?: () => DebugResource[]
  runtime: Pick<RuntimeFigures, 'check' | 'figures'>
  /** The built-in index, when the app has one. */
  magdex?: Pick<MagdexService, 'check' | 'checkTitles' | 'resources'>
}

export interface StatusChecks {
  /** Re-runs the checks a saved setting affects. */
  settingsChanged: (changed: string[]) => void
  /** GET /api/debug: versions, what's busy, and the log tail. */
  debugInfo: () => Promise<DebugInfo>
  close: () => Promise<void>
  refreshDisk: () => Promise<void>
  /** Measures the disk afresh on the next read, after torrent data was deleted. */
  cacheCleared: () => void
  diskSnapshot: () => (NonNullable<DebugInfo['disk']> & { at: number }) | null
}

/** Registers every check on `status`. */
export function createStatusChecks ({ status, config, engine, media, hls, logs, loggingStatus = () => ({ level: 'info', dropped: 0 }), version, caches = () => [], runtime, magdex }: StatusChecksOptions): StatusChecks {
  const started = Date.now()

  function registerSourceChecks (): void {
    status.removeChecks(id => id === 'sources' || id.startsWith('source:'))
    const { sources, magdexEnabled } = config()
    if (!sources.length && !magdexEnabled) {
      status.registerCheck({
        id: 'sources',
        label: 'Sources',
        ttl: Infinity,
        required: true,
        run: () => ({ level: 'error', message: 'No sources are set up. Searching by title needs one; magnet links and info hashes still work.', action: { label: 'Add a source', href: '/settings#sources' } }),
      })
    }
    for (const source of sources) {
      status.registerCheck({ id: `source:${source.id ?? hostName(source.url)}`, label: hostName(source.url), ttl: 60_000, required: true, run: signal => checkSource(source, signal) })
    }
  }

  status.registerCheck({
    id: 'explore',
    label: 'Explore',
    ttl: 60_000,
    async run (signal) {
      return await magdex?.checkTitles() ?? await checkBitmagnet(config().bitmagnetUrls, signal)
    },
  })

  // Without ffmpeg (the core image) the server still streams files as they are and the browser repackages what it
  // can; nothing is re-encoded. That is a supported mode, not a fault, so it reads as ok and only reports the state.
  status.registerCheck({
    id: 'ffmpeg',
    label: 'ffmpeg',
    ttl: Infinity,
    required: true,
    async run () {
      const ffmpeg = media.ffmpeg() ?? await media.refreshFfmpeg()
      return { level: 'ok', value: ffmpeg.version ?? 'Not installed' }
    },
  })

  // Hidden while the built-in index is off
  if (magdex) status.registerCheck({ id: 'magdex', label: 'Built-in index', ttl: 30_000, run: magdex.check })

  // Hidden unless magplay is busy without a reason
  status.registerCheck({ id: 'busy', label: 'Processor', ttl: 30_000, run: runtime.check })

  let cacheUsage = { at: 0, bytes: 0 }
  let cleared = 0
  let latestDisk: (NonNullable<DebugInfo['disk']> & { at: number }) | null = null
  let measuring: Promise<DebugInfo['disk']> | null = null
  /** Torrent cache bytes, measured at most every 30 s: it walks every file. */
  async function cachedCacheBytes (): Promise<number> {
    if (Date.now() - cacheUsage.at <= 30_000) return cacheUsage.bytes
    const before = cleared
    const measured = { at: Date.now(), bytes: await engine.cacheBytes() }
    // A walk that started before the cache was cleared counted files that are gone
    if (before === cleared) cacheUsage = measured
    return measured.bytes
  }

  async function measureDisk (): Promise<DebugInfo['disk']> {
    const { cacheDir, cacheMaxBytes } = config()
    const stat = await fs.statfs(cacheDir).catch(() => null)
    if (!stat) return null
    latestDisk = { free: stat.bavail * stat.bsize, size: stat.blocks * stat.bsize, cacheBytes: await cachedCacheBytes(), cacheMaxBytes, at: Date.now() }
    return latestDisk
  }

  function diskInfo (): Promise<DebugInfo['disk']> {
    if (!measuring) {
      const run: Promise<DebugInfo['disk']> = measureDisk().finally(() => { if (measuring === run) measuring = null })
      measuring = run
    }
    return measuring
  }

  status.registerCheck({
    id: 'disk',
    label: 'Disk',
    ttl: 30_000,
    required: true,
    async run () {
      const disk = await diskInfo()
      const { cacheDir, minFreeBytes } = config()
      if (!disk) return { level: 'error', message: `Can’t read the cache folder ${cacheDir}.`, action: storageAction }
      const value = `${formatGb(disk.free)} free`
      if (disk.free < minFreeBytes) return { level: 'error', value, message: 'Below the minimum free space: conversions stop until there is room. Only torrents that aren’t in use can be deleted to make it.', action: storageAction }
      // Eviction keeps the headroom above the minimum; well inside it, eviction isn't keeping up
      if (disk.free < minFreeBytes + freeHeadroom(disk.size) / 2) return { level: 'warn', value, message: 'Close to the minimum free space: torrents in use, or other files, are filling the disk.', action: storageAction }
      return { level: 'ok', value }
    },
  })

  registerSourceChecks()

  return {
    close: async () => { await measuring?.catch(() => {}) },
    refreshDisk: async () => { await diskInfo() },
    cacheCleared () {
      cleared++
      cacheUsage.at = 0
      measuring = null
      status.invalidate('disk')
    },
    diskSnapshot: () => latestDisk,
    settingsChanged (changed) {
      if (changed.includes('sources') || changed.includes('magdex.enabled')) registerSourceChecks()
      if (changed.includes('explore.bitmagnetUrl') || changed.includes('sources') || changed.includes('magdex.enabled') || changed.includes('magdex.titles')) status.invalidate('explore')
      if (changed.some(key => key.startsWith('cache.'))) status.invalidate('disk')
      if (changed.includes('ffmpegPath')) status.invalidate('ffmpeg')
    },
    async debugInfo () {
      const sessions = hls.summary()
      const { loads, loaded } = engine.stats()
      const { probes, subtitles, probeCache } = media.stats()
      const { maxHlsSessions, hlsMaxBytes, transcodeEncoder } = config()
      return {
        version,
        node: process.versions.node,
        uptimeS: Math.round((Date.now() - started) / 1000),
        ffmpeg: media.ffmpeg()?.version ?? null,
        serverConversion: media.serverConversion(),
        encoders: media.detectedEncoders(),
        transcodeEncoder,
        resources: [
          { id: 'conversions', label: 'Conversions', used: sessions.active, limit: maxHlsSessions },
          { id: 'torrentLoads', label: 'Torrents loading', ...loads },
          { id: 'torrents', label: 'Torrents loaded', used: loaded, limit: 0 },
          { id: 'probes', label: 'Probes', ...probes },
          { id: 'subtitles', label: 'Subtitle jobs', ...subtitles },
          { id: 'hls', label: 'Conversion storage', used: sessions.bytes, limit: hlsMaxBytes, unit: 'bytes' },
          { id: 'probeCache', label: 'Probe results cached', ...probeCache },
          ...caches(),
          ...await magdex?.resources() ?? [],
        ],
        runtime: runtime.figures(),
        disk: await diskInfo(),
        log: logs(),
        logging: loggingStatus(),
      }
    },
  }
}
