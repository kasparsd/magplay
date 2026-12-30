// The HTTP API and media routes. Handlers parse requests, call services and send api-contract shapes.
import { noopLogger } from '@magplay/observability'
import type { Logger } from '@magplay/observability'
import type { IncomingMessage } from 'node:http'
import { isCrossSite, route, sendCached } from '@magplay/http-kit'
import type { Route } from '@magplay/http-kit'
import type { HlsSessions } from '@magplay/playback'
import type { TorrentEngine } from '@magplay/torrent-engine'
import type {
  CachedTorrent, DebugInfo, ExploreFacets, ExploreResponse, LatestRelease, PlaybackDecision, ProbeResult, ProgressResponse, RecentResponse, SearchResponse, UndoResponse, SettingsErrorResponse,
  PlaybackSupport, RecentList, SettingsResponse, StatusCheck, StatusResponse, TitleResponse, TorrentInfo, TorrentStatus,
} from '@magplay/api-contract'
import { settingDef, validate } from '@magplay/api-contract'
import type { ListItem, ValueDef } from '@magplay/api-contract'
import { bitmagnetUrls, sourceConfigs } from '../config.ts'
import type { SettingsStore } from '../settings-store.ts'
import type { Delivery } from '../services/delivery.ts'
import type { Explore } from '../services/explore.ts'
import type { History } from '../services/history.ts'
import type { Users } from '../services/users.ts'
import type { Play } from '../services/play.ts'
import { playlist } from '../services/playlists.ts'
import type { SearchService } from '../services/search.ts'
import { checkBitmagnet, checkSource } from '../services/status-checks.ts'
import type { StatusChecks } from '../services/status-checks.ts'
import type { StatusRegistry } from '../services/status.ts'
import { addTorrent } from '../services/torrents.ts'
import type { Tabs } from '../services/tabs.ts'
import { HttpError } from './errors.ts'
import { serveHls } from './hls.ts'
import { SANDBOX_CSP, serveRaw, serveTar } from './media.ts'
import { PROBE_TAG } from '../services/play.ts'
import { requireUser, userRoutes } from './users.ts'
import { json, parseAddRequest, parseFileIndex, parseInfoHash, parsePlayRequest, parseProgress, readJson } from './request.ts'
import { serveSpeedtest } from './speedtest.ts'

export interface RouteDeps {
  logger?: Logger
  requestLogger?: (req: IncomingMessage) => Logger
  engine: TorrentEngine
  hls: HlsSessions
  delivery: Delivery
  tabs: Tabs
  play: Play
  search: SearchService
  history: History
  users: Users
  explore: Explore
  subtitles: { vtt: (ih: string, idx: number, track: string) => Promise<string> }
  settings: SettingsStore
  status: StatusRegistry
  checks: StatusChecks
  playbackSupport: () => PlaybackSupport
}

/**
 * There is no login, so a page on any other site the browser visits could otherwise call the server; API clients that
 * aren't browsers stay welcome. Writes refuse every cross-site browser request. Reads refuse them too unless the browser
 * is navigating to the URL (a link or a typed address), because several reads have effects: a torrent's info, probe, raw
 * or subtitle URL joins that torrent, so an image or fetch from another site could add it without a POST.
 */
export function sameOriginOnly ({ methods, pattern, handler }: Route): Route {
  const read = methods.split('|').every(method => method === 'GET' || method === 'HEAD')
  return {
    methods,
    pattern,
    handler: ctx => {
      if (isCrossSite(ctx.req) && !(read && ctx.req.headers['sec-fetch-mode'] === 'navigate')) throw new HttpError(403, 'Pages on other sites can’t use magplay.')
      return handler(ctx)
    },
  }
}

/** The address the browser reached us on, for links in playlists; never 127.0.0.1 behind a proxy. */
const requestOrigin = (req: IncomingMessage): string =>
  `${String(req.headers['x-forwarded-proto'] ?? 'http')}://${String(req.headers['x-forwarded-host'] ?? req.headers.host)}`

const index = (value: string): number => Number(value)
const CACHED_LISTED = 200

export function apiRoutes ({ engine, hls, delivery, tabs, play, search, history, users, explore, subtitles, settings, status, checks, playbackSupport, logger = noopLogger, requestLogger = () => logger }: RouteDeps): Route[] {
  /** The torrents the home page lists come from; older ones than these are left out. */
  const cached = (): Promise<CachedTorrent[]> => engine.recent(CACHED_LISTED)

  return [
    ...userRoutes(users),

    // Settings, status and debugging
    route('GET', '/api/status', async ({ res }) => json<StatusResponse>(res, 200, { ...await status.snapshot(), playback: playbackSupport() })),
    route('GET', '/api/settings', ({ res }) => json<SettingsResponse>(res, 200, settings.response())),
    route('PATCH', '/api/settings', async ({ req, res }) => {
      const result = settings.update(await readJson(req))
      if (!result.ok) return json<SettingsErrorResponse>(res, 400, { error: 'Some settings aren’t valid.', fields: result.fields })
      json<SettingsResponse>(res, 200, settings.response())
    }),
    route('POST', '/api/settings/test', async ({ req, res }) => {
      const { key, item } = await readJson(req)
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'Only sources can be tested')
      if (key === 'explore.bitmagnetUrl') {
        const url = validate(settingDef(key) as ValueDef, (item as Record<string, unknown>).url)
        const result = url.ok ? await checkBitmagnet(bitmagnetUrls(url.value as string, sourceConfigs(settings.effective.sources as ListItem[]))) : { level: 'error' as const, value: 'Invalid', message: `The address ${url.error}` }
        return json<Pick<StatusCheck, 'level' | 'value' | 'message'>>(res, 200, result)
      }
      if (key !== 'sources') throw new HttpError(400, 'Only sources can be tested')
      const checked = settings.unsavedItem(key, item as Record<string, unknown>)
      if (!checked.ok) return json<Pick<StatusCheck, 'level' | 'value' | 'message'>>(res, 200, { level: 'error', value: 'Invalid', message: checked.error })
      json<Pick<StatusCheck, 'level' | 'value' | 'message' | 'action'>>(res, 200, await checkSource(sourceConfigs([checked.item])[0]!))
    }),
    route('GET', '/api/debug', async ({ res }) => json<DebugInfo>(res, 200, await checks.debugInfo())),
    route('POST', '/api/debug/clear-torrents', async ({ res }) => {
      const cleared = await engine.clearCache()
      checks.cacheCleared()
      logger.info('torrent.cache.cleared', { count: cleared.removed, bytes: cleared.bytes })
      json(res, 200, cleared)
    }),
    route('POST', '/api/debug/clear-hls', ({ res }) => {
      const stopped = hls.stopAll()
      logger.info('hls.cache.cleared', { count: stopped })
      json(res, 200, { stopped })
    }),
    route('GET', '/api/speedtest', ({ res }) => serveSpeedtest(res)),

    // Search and Explore
    route('GET', '/api/search', async ({ req, res, query }) => json<SearchResponse>(res, 200, await search.search(query.get('q'), query.get('cat'), { logger: requestLogger(req) }))),
    route('GET', '/api/explore', async ({ res, query }) => json<ExploreResponse>(res, 200, await explore.browse(explore.params(query)))),
    route('GET', '/api/explore/facets', async ({ res, query }) => json<ExploreFacets>(res, 200, await explore.facets(explore.params(query)))),
    route('GET', '/api/explore/latest', async ({ res, query }) => json<LatestRelease[]>(res, 200, await explore.latest(explore.params(query)))),
    route('GET', '/api/title/:type/:source/:id', async ({ res, params, query }) =>
      json<TitleResponse>(res, 200, await explore.title(params.type, params.source, params.id, query))),

    // Cached torrents and the user's watch history. Whatever clears something answers with the id that undoes it.
    route('GET', '/api/recent', async ctx => {
      const user = requireUser(users, ctx)
      json<RecentResponse>(ctx.res, 200, history.lists(user.id, await cached()))
    }),
    route('DELETE', '/api/recent/:ih?', async ctx => {
      const user = requireUser(users, ctx)
      const list = ctx.query.get('list')
      if (ctx.params.ih === undefined && list !== 'continue' && list !== 'recent') throw new HttpError(400, 'Name the list to clear: continue or recent')
      const which = ctx.params.ih === undefined ? { list: list as RecentList } : { infoHash: parseInfoHash(ctx.params.ih) }
      json<UndoResponse>(ctx.res, 200, { undo: history.remove(user.id, await cached(), which) })
    }),
    route('GET', '/api/progress/:ih', ctx => json<ProgressResponse>(ctx.res, 200, { files: history.progress(requireUser(users, ctx).id, parseInfoHash(ctx.params.ih)) })),
    route('PUT', '/api/progress/:ih/:idx', async ctx => {
      const user = requireUser(users, ctx)
      const ih = parseInfoHash(ctx.params.ih)
      const idx = parseFileIndex(ctx.params.idx)
      history.save(user.id, ih, idx, parseProgress(await readJson(ctx.req)))
      if (!history.knows(ih, idx)) {
        const torrent = (await cached()).find(t => t.infoHash === ih)
        const file = torrent?.playable.find(f => f.idx === idx)
        // A track is no film: it would share its state with the rest of its album, or with the film it came with
        if (file && !file.isAudio) history.see({ infoHash: ih, idx, name: file.name, torrentName: torrent!.name ?? file.name, season: file.season, episode: file.episode })
        else if (torrent) history.seeOther(ih, idx)
      }
      json(ctx.res, 200, { ok: true })
    }),
    route('DELETE', '/api/progress/:ih?/:idx?', ctx => {
      const { ih, idx } = ctx.params
      const undo = history.forget(requireUser(users, ctx).id, ih === undefined ? undefined : parseInfoHash(ih), idx === undefined ? undefined : parseFileIndex(idx))
      json<UndoResponse>(ctx.res, 200, { undo })
    }),
    route('POST', '/api/undo/:id', ctx => {
      if (!history.undo(requireUser(users, ctx).id, ctx.params.id)) throw new HttpError(410, 'This can no longer be undone')
      json(ctx.res, 200, { ok: true })
    }),

    // Torrents and playback
    route('POST', '/api/torrents', async ({ req, res }) => json<TorrentInfo>(res, 200, await addTorrent(engine, search, parseAddRequest(await readJson(req))))),
    route('GET', '/api/torrents/:ih', async ({ res, params }) => json<TorrentInfo>(res, 200, await engine.info(params.ih))),
    /**
     * Torrent activity; the player adds idx (its file), session/pos (its ffmpeg session, kept alive by this poll), and
     * tab/need to learn what its reads of the file (and the probe's) are waiting for.
     */
    route('GET', '/api/torrents/:ih/status', ({ res, params, query }) => {
      const tab = query.get('tab')
      const out = engine.status(params.ih, { idx: query.has('idx') ? Number(query.get('idx')) : undefined, waitFor: tab ? [tab, PROBE_TAG] : undefined, need: Number(query.get('need')) || undefined })
      const id = query.get('session')
      const s = id ? hls.touch(id, Number(query.get('pos'))) : null
      json<TorrentStatus>(res, 200, { ...out, preparation: query.has('idx') ? play.preparation(params.ih, Number(query.get('idx'))) : null, session: s ? hls.stats(s) : null, delivery: s ? delivery.rate(id!) : null })
    }),
    route('GET', '/api/probe/:ih/:idx', async ({ req, res, params }) => {
      const info: ProbeResult = await play.probe(params.ih, index(params.idx), { logger: requestLogger(req) })
      sendCached(req, res, JSON.stringify(info), { 'Content-Type': 'application/json' })
    }),
    route('POST', '/api/play', async ({ req, res }) =>
      json<PlaybackDecision>(res, 200, await play.play(parsePlayRequest(await readJson(req)), () => res.destroyed, { logger: requestLogger(req) }))),
    route('POST', '/api/play/tab/:tab', ({ res, params }) => {
      tabs.close(params.tab)
      json(res, 200, { ok: true })
    }),
    route('DELETE|POST', '/api/play/:session', ({ res, params }) => { // POST too, for navigator.sendBeacon
      hls.stop(params.session)
      json(res, 200, { ok: true })
    }),

    // Media
    // An optional trailing file name lets external players show a title and guess the format
    route('GET|HEAD', '/raw/:ih/:idx/:name?', ({ req, res, params, query }) => serveRaw(req, res, engine, params.ih, index(params.idx), { download: query.has('download'), tag: query.get('r') ?? undefined })),
    route('GET|HEAD', '/tar/:ih/:name?', ({ req, res, params }) => serveTar(req, res, engine, params.ih)),
    route('GET', '/playlist.m3u', async ({ req, res, query }) => {
      const { filename, body } = await playlist(engine, requestOrigin(req), query.get('ih'), query.get('idx'))
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` })
      res.end(body)
    }),
    route('GET', '/hls/:session/:file', ({ req, res, params }) => serveHls(req, res, hls, delivery, params.session, params.file)),
    route('GET', '/art/:ih/:idx', async ({ req, res, params }) => {
      const art = await play.art(params.ih, index(params.idx), { logger: requestLogger(req) })
      if (!art) throw new HttpError(404, 'No picture in this file')
      const headers = { 'Content-Type': art.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': SANDBOX_CSP }
      sendCached(req, res, Buffer.from(art.data), headers, 'private, max-age=3600, must-revalidate')
    }),
    route('GET', '/subs/:ih/:idx/:track', async ({ req, res, params }) => {
      const text = await subtitles.vtt(params.ih, index(params.idx), params.track)
      sendCached(req, res, text, { 'Content-Type': 'text/vtt; charset=utf-8' })
    }),
  ].map(sameOriginOnly)
}
