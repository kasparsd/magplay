// The magplay server as one object: createApp() builds the packages and services from a config,
// listen() binds the port and close() releases everything. Nothing happens at import time.
import http from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createLogging, createMetrics } from '@magplay/observability'
import type { Logger, Logging } from '@magplay/observability'
import type { DebugResource } from '@magplay/api-contract'
import { createRouter, route } from '@magplay/http-kit'
import { createHlsSessions, createMediaTools } from '@magplay/playback'
import type { HlsSessions, SpawnProcess } from '@magplay/playback'
import { createTorrentEngine } from '@magplay/torrent-engine'
import type { AppConfig, Config } from './config.ts'
import { HttpError, toHttpError } from './http/errors.ts'
import { json } from './http/request.ts'
import { isJellyfinPath, jellyfinRoutes } from './http/jellyfin.ts'
import { apiRoutes, sameOriginOnly } from './http/routes.ts'
import { SECURITY_HEADERS, staticRoutes } from './http/static.ts'
import { createDelivery } from './services/delivery.ts'
import { createExplore } from './services/explore.ts'
import { createHistory } from './services/history.ts'
import { createUsers } from './services/users.ts'
import { createMagdexService } from './services/magdex.ts'
import type { LoadMagdex } from './services/magdex.ts'
import { createPlay } from './services/play.ts'
import { createRuntimeFigures } from './services/runtime-figures.ts'
import { createSearchService } from './services/search.ts'
import { createStatusChecks } from './services/status-checks.ts'
import { createStatus } from './services/status.ts'
import { createSubtitles } from './services/subtitles.ts'
import { createTabs } from './services/tabs.ts'
import { version } from './version.ts'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** Bytes per second. Sharing faster than this may keep a small processor busy, which is no fault. */
const BUSY_UPLOAD = 1024 ** 2

export interface AppOptions {
  config: AppConfig
  logging?: Logging
  pagesDir?: string
  distDir?: string
  /** Replaces ffmpeg for HLS sessions, for tests. */
  spawnProcess?: SpawnProcess
  /** Replaces the magdex package, for tests, which must not crawl. */
  loadMagdex?: LoadMagdex
}

export interface App {
  server: Server
  metrics: () => Promise<string>
  listenMetrics: (port?: number, host?: string) => Promise<number>
  /** The HLS sessions, for diagnostics and tests. */
  hls: HlsSessions
  /** Binds the HTTP port (the config's when omitted) and resolves with the bound port. */
  listen: (port?: number) => Promise<number>
  /** Startup checks: a warning when there are no sources, and whether ffmpeg runs. Explore's counts start loading. */
  startupChecks: () => void
  /** Stops accepting requests, ends open ones (streams included), stops every ffmpeg and closes the torrent engine. */
  close: () => Promise<void>
}

/** Fails if the HLS folder can't be created; the torrent engine is created after it, so nothing is left bound. */
export function createApp ({ config, logging: suppliedLogging, pagesDir = path.join(repoRoot, 'apps/client'), distDir = path.join(repoRoot, 'dist/client'), spawnProcess, loadMagdex }: AppOptions): App {
  const current = config.current
  const boot = current()
  let port = boot.port
  const logging = suppliedLogging ?? createLogging({ level: boot.logLevel, version })
  const log = logging.logger
  const telemetry = createMetrics({ version, runtime: false })
  const metrics = telemetry.metrics
  let configurationRevision = 0

  let detectedEncoders: string[] = []
  const tabs = createTabs(() => hls)
  const delivery = createDelivery()
  const hls = createHlsSessions({
    dir: path.join(boot.cacheDir, 'hls'),
    logger: log.child({ component: 'hls' }),
    metrics,
    live: () => {
      const c = current()
      return { ffmpegPath: c.ffmpegPath, maxSessions: c.maxHlsSessions, hlsMaxBytes: c.hlsMaxBytes, minFreeBytes: c.minFreeBytes, transcodeMaxHeight: c.transcodeMaxHeight, transcodeEncoder: c.transcodeEncoder, vaapiDevice: c.vaapiDevice, detectedEncoders }
    },
    onStop: id => {
      tabs.forget(id)
      delivery.forget(id)
    },
    ...(spawnProcess && { spawnProcess }),
  })
  const media = createMediaTools({
    logger: log.child({ component: 'media' }),
    metrics,
    live: () => {
      const c = current()
      return { ffmpegPath: c.ffmpegPath, vaapiDevice: c.vaapiDevice, maxProbes: c.maxProbes, maxSubtitleJobs: c.maxSubtitleJobs }
    },
  })
  const engine = createTorrentEngine({
    dir: path.join(boot.cacheDir, 'torrents'),
    logger: log.child({ component: 'torrent' }),
    metrics,
    port: boot.torrentPort,
    dht: boot.dhtEnabled,
    lsd: boot.lsdEnabled,
    live: () => {
      const c = current()
      return {
        maxLoads: c.maxTorrentLoads,
        extraTrackers: c.extraTrackers,
        metadataTimeoutMs: c.metadataTimeoutMs,
        checkingTimeoutMs: c.checkingTimeoutMs,
        idleMs: c.idleTorrentMs,
        cacheMaxBytes: c.cacheMaxBytes,
        minFreeBytes: c.minFreeBytes,
        seeding: { enabled: c.seedingEnabled, ratio: c.seedingRatio },
      }
    },
  })

  /** The probe and ffmpeg read torrent files through /raw on the loopback address. */
  const input = (ih: string, idx: number, tag?: string): string => `http://127.0.0.1:${port}/raw/${ih}/${idx}${tag ? `?r=${tag}` : ''}`
  const play = createPlay({ engine, media, tabs, input, logger: log.child({ component: 'playback' }), metrics, policy: () => ({ serverConversion: media.serverConversion(), allowTranscode: current().allowTranscode, transcodeMaxHeight: current().transcodeMaxHeight }) })
  const history = createHistory({ db: config.db })
  const users = createUsers(config.db)
  const subtitles = createSubtitles({ engine, media, input })
  const status = createStatus({ logger: log.child({ component: 'status' }) })
  // Its folder is beside torrents/ and hls/, which are all that eviction and the clear buttons delete
  const magdex = createMagdexService({ dataDir: path.join(boot.cacheDir, 'magdex'), minFreeBytes: () => current().minFreeBytes, logger: log.child({ component: 'magdex' }), onChange: () => { status.invalidate('magdex'); status.invalidate('explore') }, ...(loadMagdex && { load: loadMagdex }) })
  magdex.setTitles(boot.magdexTitlesEveryDays)
  magdex.setSaveInterval(boot.magdexSaveIntervalS)
  magdex.setEnabled(boot.magdexEnabled)
  const search = createSearchService({ builtIn: magdex.source, sources: () => current().sources, timeoutMs: () => current().searchTimeoutMs, engine, logger: log.child({ component: 'search' }), metrics })
  const explore = createExplore({ builtIn: magdex.browser, urls: () => current().bitmagnetUrls, timeoutMs: () => current().searchTimeoutMs, showAdult: () => current().showAdult, logger: log.child({ component: 'explore' }), metrics })
  // Whether ffmpeg runs decides server-side conversion; the full image has it, the core image doesn't
  const checkFfmpeg = (): Promise<void> => media.refreshFfmpeg().then(f => { detectedEncoders = f.encoders; status.invalidate('ffmpeg') })
  const ffmpegChecked = checkFfmpeg()
  const caches = (): DebugResource[] => {
    const subs = subtitles.stats()
    return [
      { id: 'subtitleCache', label: 'Subtitle tracks cached', used: subs.tracks, limit: subs.limit },
      { id: 'subtitleBytes', label: 'Subtitle cache size', used: subs.bytes, limit: subs.byteLimit, unit: 'bytes' },
      { id: 'links', label: 'Download links remembered', ...search.linkStats() },
      { id: 'exploreCache', label: 'Explore answers cached', ...explore.cacheStats() },
    ]
  }
  telemetry.startRuntime()
  const runtime = createRuntimeFigures({
    fullCollections: telemetry.fullCollections,
    crawler: () => magdex.activity().crawler,
    working () {
      const { loads, inUse, uploadSpeed } = engine.stats()
      const { probes, subtitles: tracks } = media.stats()
      return hls.summary().active + loads.used + inUse + probes.used + tracks.used > 0 || uploadSpeed > BUSY_UPLOAD || magdex.activity().working
    },
  })
  const checks = createStatusChecks({ status, config: current, engine, media, hls, logs: logging.tail, loggingStatus: logging.status, version, caches, runtime, magdex })

  // Saved settings apply without a restart: rebuild what was built from them
  const unsubscribe = config.onChange((next, changed) => {
    configurationRevision++
    log.info('settings.changed', { changed, configurationRevision })
    if (changed.includes('ffmpegPath') || changed.includes('transcode.encoder')) checkFfmpeg().catch(() => {})
    if (changed.includes('magdex.titles') || changed.includes('magdex.titlesEveryDays')) magdex.setTitles(next.magdexTitlesEveryDays)
    if (changed.includes('magdex.saveIntervalS')) magdex.setSaveInterval(next.magdexSaveIntervalS)
    if (changed.includes('magdex.enabled')) magdex.setEnabled(next.magdexEnabled)
    if (changed.includes('sources') || changed.includes('search.timeoutS') || changed.includes('magdex.enabled')) search.rebuild()
    if (changed.includes('sources') || changed.includes('explore.bitmagnetUrl') || changed.includes('magdex.enabled') || changed.includes('magdex.titles')) explore.rebuild()
    checks.settingsChanged(changed)
  })

  const requestLogs = new WeakMap<IncomingMessage, Logger>()
  const startedAt = Date.now()
  let closing: Promise<void> | null = null
  const match = createRouter([
    // Liveness and readiness for Docker and proxies: cheap, no upstream calls; 503 once shutdown has begun
    route('GET', '/health', ({ res }) => {
      json(res, closing ? 503 : 200, { ok: !closing, uptimeS: Math.round((Date.now() - startedAt) / 1000) })
    }),
    ...staticRoutes({ pagesDir, distDir }),
    ...apiRoutes({ engine, hls, delivery, tabs, play, search, history, users, explore, subtitles, settings: config.settings, status, checks, playbackSupport: () => ({ serverConversion: media.serverConversion(), transcoding: media.serverConversion() && current().allowTranscode }), logger: log, requestLogger: req => requestLogs.get(req) ?? log }),
    ...(boot.jellyfinEnabled ? jellyfinRoutes({ engine, search, play, users, history, logger: log.child({ component: 'jellyfin' }) }).map(sameOriginOnly) : []),
  ])

  async function handle (req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store') // Safe default for live APIs, mutations, redirects and errors.
    const requestId = randomUUID()
    res.setHeader('X-Request-Id', requestId)
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value)
    const requestLog = log.child({ component: 'http', requestId, configurationRevision })
    requestLogs.set(req, requestLog)
    const started = performance.now()
    let pattern = 'unmatched'
    let terminal = false
    const finish = (): void => {
      if (terminal) return
      terminal = true
      const aborted = !res.writableFinished
      const status = aborted ? 499 : res.statusCode
      const durationMs = performance.now() - started
      metrics.http(pattern, req.method ?? 'GET', status, durationMs / 1000)
      requestLog[status >= 500 ? 'warn' : 'debug'](aborted ? 'http.request.aborted' : 'http.request.completed', { route: pattern, method: req.method, status, aborted, durationMs })
    }
    res.once('finish', finish)
    res.once('close', finish)
    let url: URL | undefined
    try {
      try { url = new URL(req.url ?? '', 'http://localhost') } catch { pattern = 'malformed'; throw new HttpError(400, 'Malformed URL') }
      // Jellyfin apps write paths and query names in any case
      const jellyfin = boot.jellyfinEnabled && isJellyfinPath(url.pathname)
      const pathname = jellyfin ? url.pathname.toLowerCase() : url.pathname
      const query = jellyfin ? new URLSearchParams([...url.searchParams].map(([name, value]): [string, string] => [name.toLowerCase(), value])) : url.searchParams
      const found = match(req.method ?? 'GET', pathname) ?? (req.method === 'HEAD' ? match('GET', pathname) : null)
      // Says what an app asked for that isn't here yet
      if (!found && jellyfin) requestLog.info('jellyfin.unhandled', { method: req.method, route: pathname })
      if (!found) throw new HttpError(404, 'Not found')
      pattern = found.pattern
      await found.handler({ requestId, req, res, params: found.params, query })
    } catch (err) {
      const failure = toHttpError(err)
      if (failure.unexpected) requestLog.error('http.failed', { err, route: pattern })
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (failure.retryAfter) res.setHeader('Retry-After', String(failure.retryAfter))
      json(res, failure.status, { error: failure.message })
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => { log.error('http.responding.failed', { err }); res.destroy() })
  })
  server.requestTimeout = 0 // /raw streams stay open for as long as playback needs

  const management = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value)
    if (req.method !== 'GET' || req.url !== '/metrics') { res.writeHead(404); res.end(); return }
    telemetry.registry.metrics().then(body => {
      if (res.destroyed) return
      res.setHeader('Content-Type', telemetry.registry.contentType)
      res.end(body)
    }, () => { res.writeHead(500); res.end() })
  })
  const snapshot = (): void => {
    const h = hls.summary()
    const e = engine.stats()
    const m = media.stats()
    telemetry.slots('hls', h.active, current().maxHlsSessions)
    telemetry.slots('torrent', e.loads.used, e.loads.limit)
    telemetry.slots('probe', m.probes.used, m.probes.limit)
    telemetry.slots('subtitle', m.subtitles.used, m.subtitles.limit)
    telemetry.storage('hls', h.bytes)
    telemetry.cache('probe', m.probeCache.used)
    telemetry.cache('subtitle', subtitles.stats().tracks)
    telemetry.cache('links', search.linkStats().used)
    telemetry.cache('explore', explore.cacheStats().used)
    telemetry.drops(logging.status().dropped)
    telemetry.crawler(magdex.activity().crawler)
    const disk = checks.diskSnapshot()
    if (disk) {
      telemetry.storage('free', disk.free)
      telemetry.storage('torrent', disk.cacheBytes)
      telemetry.observed(disk.at)
    }
  }
  snapshot()
  const sampler = setInterval(snapshot, 1000)
  sampler.unref()
  const runtimeSampler = setInterval(runtime.sample, 10_000)
  runtimeSampler.unref()
  // Shares the existing bounded disk measurement, never a scan on scrape.
  const sampleDisk = (): void => { checks.refreshDisk().catch(() => {}) }
  sampleDisk()
  const diskSampler = setInterval(sampleDisk, 30_000)
  diskSampler.unref()

  return {
    server,
    metrics: async () => { snapshot(); return await telemetry.registry.metrics() },
    listenMetrics (wanted = boot.metricsPort, host = boot.metricsHost) {
      return new Promise((resolve, reject) => {
        management.once('error', reject)
        management.listen(wanted, host, () => {
          management.off('error', reject)
          const address = management.address()
          const port = typeof address === 'object' && address ? address.port : wanted
          log.info('metrics.listening', { port })
          resolve(port)
        })
      })
    },
    hls,
    listen (wanted = boot.port) {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(wanted, () => {
          server.off('error', reject)
          const address = server.address()
          port = typeof address === 'object' && address ? address.port : wanted
          log.info('server.listening', { port, count: current().sources.length }, 'magplay listening')
          resolve(port)
        })
      })
    },
    startupChecks () {
      startupWarnings(current(), log)
      ffmpegChecked.catch(() => {})
      explore.warm()
    },
    close () {
      closing ??= (async () => {
        unsubscribe()
        clearInterval(sampler)
        clearInterval(diskSampler)
        clearInterval(runtimeSampler)
        const stoppedMetrics = new Promise<void>(resolve => management.close(() => resolve()))
        management.closeAllConnections()
        const stopped = new Promise<void>(resolve => server.close(() => resolve()))
        // Media streams and status polls would hold close() open; nothing is mid-write that matters
        server.closeAllConnections()
        await Promise.all([stopped, stoppedMetrics, hls.close(), engine.close(), checks.close(), magdex.close()])
        config.db.close()
        telemetry.close()
        await logging.flush()
      })()
      return closing
    },
  }
}

/** Note missing indexers at startup, not on the first search. (ffmpeg is checked by the media tools.) */
function startupWarnings (c: Config, logger: Logger): void {
  if (!c.sources.length && !c.magdexEnabled) {
    logger.warn('server.sources.missing', {}, 'No sources configured. Add one in Settings → Sources.')
  }
}
