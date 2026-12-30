// A small slice of Jellyfin's API, so its apps can sign in as a user, search, direct-play and keep watch state. A test
// of the idea (docs/plans/tv-app.md): on unless JELLYFIN_ENABLED=false, no conversion.
// Field lists follow what Jellyfin's SDK models require; a missing one makes an app fail to read the answer.
import type { ServerResponse } from 'node:http'
import { route } from '@magplay/http-kit'
import type { Route } from '@magplay/http-kit'
import { noopLogger } from '@magplay/observability'
import type { Logger } from '@magplay/observability'
import type { TorrentEngine } from '@magplay/torrent-engine'
import { progressEntry } from '@magplay/api-contract'
import type { SearchResult, User } from '@magplay/api-contract'
import type { History, WorkState } from '../services/history.ts'
import type { Play } from '../services/play.ts'
import type { SearchService } from '../services/search.ts'
import { addTorrent } from '../services/torrents.ts'
import { authorizationFields, tokenOf } from '../services/users.ts'
import type { Users } from '../services/users.ts'
import { fileWork, parseTitle, workKey } from '../services/works.ts'
import type { Release, Work } from '../services/works.ts'
import { HttpError } from './errors.ts'
import { createMusic, MUSIC_ID, musicView } from './jellyfin-music.ts'
import type { MusicEntry } from './jellyfin-music.ts'
import { hexId, mediaSource, page, plain, remember, SERVER_ID, TICKS_PER_SECOND, userData } from './jellyfin-shared.ts'
import { serveRaw } from './media.ts'
import { json, readJson } from './request.ts'
import { requireUser } from './users.ts'

/** The first path segment of what Jellyfin apps call. Their paths come in any case. */
const FAMILIES = new Set(['system', 'users', 'userviews', 'userfavoriteitems', 'userplayeditems', 'useritems', 'items', 'videos', 'sessions', 'branding', 'quickconnect', 'displaypreferences', 'shows', 'genres', 'persons', 'userimage', 'mediasegments', 'socket', 'playback', 'library', 'localization', 'plugins', 'livetv', 'movies', 'search', 'audio', 'artists', 'musicgenres'])
export const isJellyfinPath = (pathname: string): boolean => FAMILIES.has(pathname.split('/')[1]?.toLowerCase() ?? '')

type Item = Work & { id: string }
const itemOf = (work: Work): Item => ({ ...work, id: hexId(work.work) })
const VERSION = '12.4.0'
const RECENT_ID = hexId('magplay-recent')
/** What was asked to play, for the reports that follow. */
interface Playing { ih: string, idx: number, duration: number | null }

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

/** Releases of the same film are versions of one item. */
export function groupReleases (results: readonly SearchResult[]): Item[] {
  const items = new Map<string, Item>()
  for (const r of results) {
    const key = r.infoHash ?? r.magnet ?? r.linkId
    if (!key) continue
    const { name, year } = parseTitle(r.title)
    const work = workKey(name, year)
    const item = items.get(work) ?? itemOf({ work, name, year, releases: [] })
    items.set(work, item)
    item.releases.push({ id: hexId(`release:${key}`), label: r.title, size: r.size, infoHash: r.infoHash, magnet: r.magnet, linkId: r.linkId })
  }
  return [...items.values()]
}

const itemDto = (item: Item, state?: WorkState, detailed = false): object => ({
  RunTimeTicks: state?.duration ? Math.round(state.duration * TICKS_PER_SECOND) : undefined,
  Name: item.name,
  ServerId: SERVER_ID,
  Id: item.id,
  Type: 'Movie',
  MediaType: 'Video',
  IsFolder: false,
  LocationType: 'FileSystem',
  PlayAccess: 'Full',
  VideoType: 'VideoFile',
  ProductionYear: item.year ?? undefined,
  ImageTags: {},
  BackdropImageTags: [],
  UserData: userData(item.id, state),
  ...(detailed && { MediaSources: item.releases.map(r => mediaSource(r)), MediaStreams: [] }),
})

const recentView = {
  Name: 'Recent',
  ServerId: SERVER_ID,
  Id: RECENT_ID,
  Type: 'CollectionFolder',
  CollectionType: 'movies',
  MediaType: 'Unknown',
  IsFolder: true,
  ImageTags: {},
  BackdropImageTags: [],
  UserData: userData(RECENT_ID),
}

/** The Recent view holds movies only, so a list that asks for other types gets nothing. */
const wantsMovies = (query: URLSearchParams): boolean => {
  const named = (name: string): string[] => query.getAll(name).join(',').toLowerCase().split(',').filter(Boolean)
  const included = named('includeitemtypes')
  return !named('excludeitemtypes').includes('movie') && (!included.length || included.includes('movie'))
}

export interface JellyfinDeps {
  engine: TorrentEngine
  search: SearchService
  play: Pick<Play, 'probe' | 'art'>
  users: Users
  history: History
  logger?: Logger
}

const CONFIGURATION = {
  PlayDefaultAudioTrack: true,
  DisplayMissingEpisodes: false,
  GroupedFolders: [],
  SubtitleMode: 'Default',
  DisplayCollectionsView: false,
  EnableLocalPassword: false,
  OrderedViews: [],
  LatestItemsExcludes: [],
  MyMediaExcludes: [],
  HidePlayedInLatest: false,
  RememberAudioSelections: true,
  RememberSubtitleSelections: true,
  EnableNextEpisodeAutoPlay: true,
}

const POLICY = {
  IsAdministrator: false,
  IsHidden: false,
  IsDisabled: false,
  EnableCollectionManagement: false,
  EnableSubtitleManagement: false,
  EnableLyricManagement: false,
  EnableUserPreferenceAccess: true,
  EnableRemoteControlOfOtherUsers: false,
  EnableSharedDeviceControl: false,
  EnableRemoteAccess: true,
  EnableLiveTvManagement: false,
  EnableLiveTvAccess: false,
  EnableMediaPlayback: true,
  EnableAudioPlaybackTranscoding: false,
  EnableVideoPlaybackTranscoding: false,
  EnablePlaybackRemuxing: false,
  ForceRemoteSourceTranscoding: false,
  EnableContentDeletion: false,
  EnableContentDownloading: false,
  EnableSyncTranscoding: false,
  EnableMediaConversion: false,
  EnableAllDevices: true,
  EnableAllChannels: false,
  EnableAllFolders: true,
  EnablePublicSharing: false,
  InvalidLoginAttemptCount: 0,
  LoginAttemptsBeforeLockout: -1,
  MaxActiveSessions: 0,
  RemoteClientBitrateLimit: 0,
  SyncPlayAccess: 'None',
  AuthenticationProviderId: 'Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider',
  PasswordResetProviderId: 'Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider',
}

export function jellyfinRoutes ({ engine, search, play, users, history, logger = noopLogger }: JellyfinDeps): Route[] {
  // What has been listed, so that an app can ask for it by id. Oldest first out.
  const items = new Map<string, Item>()
  const keep = (list: Item[]): Item[] => {
    for (const item of list) remember(items, item.id, item)
    return list
  }
  const found = (id: string): Item => {
    const item = items.get(plain(id))
    if (!item) throw new HttpError(404, 'Unknown item: search for it again')
    return item
  }
  const recent = async (): Promise<Item[]> => {
    const byWork = new Map<string, Item>()
    for (const t of await engine.recent(50)) {
      if (t.playable[0]?.isAudio) continue // music and audiobooks are in the Music view
      const label = t.name ?? t.infoHash
      const { name, year } = parseTitle(label)
      const work = workKey(name, year)
      const item = byWork.get(work) ?? itemOf({ work, name, year, releases: [] })
      byWork.set(work, item)
      item.releases.push({ id: hexId(`release:${t.infoHash}`), label, size: t.length, infoHash: t.infoHash, magnet: null, linkId: null })
    }
    return keep([...byWork.values()])
  }
  const playing = new Map<string, Playing>()
  const music = createMusic({ engine, search, play, history, logger })

  /**
   * The release's torrent and the file to play: the item's own episode, else the largest video.
   * Season packs aren't listed episode by episode yet, but what was watched of them is resumed by episode.
   */
  async function video (item: Item, release: Release): Promise<{ ih: string, idx: number, name: string, size: number }> {
    const { infoHash, magnet, linkId } = release
    const torrent = await addTorrent(engine, search, { ...(infoHash && { infoHash }), ...(magnet && { magnet }), ...(linkId && { linkId }) })
    const videos = torrent.files.filter(f => f.isVideo).sort((a, b) => b.size - a.size)
    const file = videos.find(f => fileWork(torrent.name ?? release.label, f.season, f.episode).work === item.work) ?? videos[0]
    if (!file) throw new HttpError(404, 'This torrent has no video')
    release.infoHash = torrent.infoHash
    history.see({ infoHash: torrent.infoHash, idx: file.idx, name: file.name, torrentName: torrent.name ?? release.label, season: file.season, episode: file.episode })
    if (!playing.has(playingKey(item, release.id))) remember(playing, playingKey(item, release.id), { ih: torrent.infoHash, idx: file.idx, duration: null })
    return { ih: torrent.infoHash, idx: file.idx, name: file.name, size: file.size }
  }
  // A pack's episodes are separate items that share a release
  const playingKey = (item: Item, releaseId: string): string => `${item.id}:${releaseId}`
  const releaseOf = (item: Item, id: string | null): Release => item.releases.find(r => r.id === id) ?? item.releases[0]!

  const serverInfo = { ServerName: 'magplay', Version: VERSION, ProductName: 'Jellyfin Server', OperatingSystem: '', Id: SERVER_ID, StartupWizardCompleted: true }
  const now = (): string => new Date().toISOString()
  const userDto = (user: User): object => ({
    Name: user.name,
    ServerId: SERVER_ID,
    Id: user.id,
    HasPassword: false,
    HasConfiguredPassword: false,
    HasConfiguredEasyPassword: false,
    EnableAutoLogin: false,
    Configuration: { ...CONFIGURATION, ...users.config(user.id) },
    // As saved; nothing in it is enforced while there are no passwords
    Policy: { ...POLICY, ...users.policy(user.id) },
  })

  const dto = (user: User | null) => (item: Item, detailed = false): object => itemDto(item, user ? history.state(user.id, item.work, item.releases) : undefined, detailed)
  const render = (user: User | null) => (entry: Item | MusicEntry): object => 'kind' in entry ? music.dto(user?.id ?? null, entry) : dto(user)(entry)
  const listOf = (works: Work[]): Item[] => keep(works.map(itemOf))
  const none = (): object => ({ Items: [], TotalRecordCount: 0, StartIndex: 0 })
  const noContent = ({ res }: { res: ServerResponse }): void => { res.writeHead(204).end() }

  /** Changes what the signed-in user has marked on an item, and answers with its new state. */
  const marking = (methods: string, pattern: string, marks: (method: string, query: URLSearchParams) => Parameters<History['mark']>[2]): Route => route(methods, pattern, ctx => {
    const user = requireUser(users, ctx)
    const { id } = ctx.params as { id: string }
    const changes = marks(ctx.req.method!, ctx.query)
    return music.entry(items.has(plain(id)) ? '' : id).then(entry => {
      if (entry) return json(ctx.res, 200, music.mark(user.id, entry, changes))
      const item = found(id)
      history.keep(item)
      history.mark(user.id, item.work, changes)
      json(ctx.res, 200, userData(item.id, history.state(user.id, item.work, item.releases)))
    })
  })

  const displayDefaults = { SortBy: 'SortName', SortOrder: 'Ascending', ScrollDirection: 'Horizontal', RememberIndexing: false, RememberSorting: false, ShowBackdrop: false, ShowSidebar: false, PrimaryImageHeight: 250, PrimaryImageWidth: 250, CustomPrefs: {} }
  const displaySubject = (id: string, query: URLSearchParams): string => `display:${query.get('client') ?? ''}:${id}`

  /** A fixed JSON answer. */
  const answer = (methods: string, pattern: string, body: () => unknown): Route => route(methods, pattern, ({ res }) => json(res, 200, body()))

  return [
    answer('GET', '/system/info/public', () => serverInfo),
    answer('GET', '/system/info', () => serverInfo),
    answer('GET|POST', '/system/ping', () => 'Jellyfin Server'),
    answer('GET', '/system/endpoint', () => ({ IsLocal: false, IsInNetwork: true })),
    answer('GET', '/branding/configuration', () => ({ LoginDisclaimer: '', CustomCss: '', SplashscreenEnabled: false })),
    answer('GET', '/quickconnect/enabled', () => false),

    // No passwords yet: the name picks the user and whatever password is sent is ignored
    route('POST', '/users/authenticatebyname', async ({ req, res }) => {
      const { Username } = await readJson(req)
      const user = users.byName(text(Username))
      if (!user) throw new HttpError(401, 'No such user')
      const { deviceid, device, client, version } = authorizationFields(req)
      const token = users.signIn(user.id, { deviceId: deviceid, deviceName: device, app: client, version })
      json(res, 200, {
        User: userDto(user),
        AccessToken: token,
        ServerId: SERVER_ID,
        SessionInfo: {
          Id: hexId(`session:${token}`),
          UserId: user.id,
          UserName: user.name,
          ServerId: SERVER_ID,
          LastActivityDate: now(),
          LastPlaybackCheckIn: now(),
          IsActive: true,
          SupportsMediaControl: false,
          SupportsRemoteControl: false,
          HasCustomDeviceName: false,
          PlayableMediaTypes: ['Video', 'Audio'],
          SupportedCommands: [],
        },
      })
    }),
    answer('GET', '/users/public', () => users.list().map(userDto)),
    answer('GET', '/users', () => users.list().map(userDto)),
    route('GET', '/users/me', ctx => json(ctx.res, 200, userDto(requireUser(users, ctx)))),
    route('GET', '/users/:user', ctx => json(ctx.res, 200, userDto(users.byId(plain(ctx.params.user)) ?? requireUser(users, ctx)))),
    ...['/users/configuration', '/users/:user/configuration'].map(pattern => route('POST', pattern, async ctx => {
      const user = requireUser(users, ctx)
      users.setConfig(user.id, await readJson(ctx.req))
      ctx.res.writeHead(204).end()
    })),
    route('POST', '/users/:user/policy', async ({ req, res, params }) => {
      const user = users.byId(plain(params.user))
      if (!user) throw new HttpError(404, 'No such user')
      users.setPolicy(user.id, await readJson(req))
      res.writeHead(204).end()
    }),
    route('GET', '/displaypreferences/:id', ctx => {
      const user = users.userFor(ctx.req, ctx.query)
      const saved = user ? users.meta(user.id, displaySubject(ctx.params.id, ctx.query))['jellyfin.displayPreferences'] : undefined
      json(ctx.res, 200, { ...displayDefaults, ...saved as object, Id: ctx.params.id })
    }),
    route('POST', '/displaypreferences/:id', async ctx => {
      const user = requireUser(users, ctx)
      users.setMeta(user.id, displaySubject(ctx.params.id, ctx.query), 'jellyfin.displayPreferences', await readJson(ctx.req))
      ctx.res.writeHead(204).end()
    }),
    route('POST', '/sessions/capabilities/:full?', noContent),
    route('POST', '/sessions/playing/ping', noContent),
    route('POST', '/sessions/playing/:event?', async ctx => {
      const user = requireUser(users, ctx)
      const body = await readJson(ctx.req)
      if (!items.has(plain(text(body.ItemId))) && await music.report(user.id, text(body.ItemId), Number(body.PositionTicks) / TICKS_PER_SECOND)) return noContent(ctx)
      const item = items.get(plain(text(body.ItemId)))
      const at = item && playing.get(playingKey(item, plain(text(body.MediaSourceId) || releaseOf(item, null).id)))
      const position = Number(body.PositionTicks) / TICKS_PER_SECOND
      // The first seconds aren't resumed, and saving them would lose where an earlier viewing stopped
      const update = at && position >= 5 ? progressEntry(position, at.duration) : null
      const track = (value: unknown): number | null => typeof value === 'number' && Number.isInteger(value) ? value : null
      if (at && update) {
        history.keep(item)
        history.save(user.id, at.ih, at.idx, update, { audioTrack: track(body.AudioStreamIndex), subtitleTrack: track(body.SubtitleStreamIndex) })
      }
      ctx.res.writeHead(204).end()
    }),
    route('POST', '/sessions/logout', ({ req, res, query }) => {
      const token = tokenOf(req, query)
      if (token) users.signOut(token)
      res.writeHead(204).end()
    }),

    ...['/userfavoriteitems/:id', '/users/:user/favoriteitems/:id'].map(pattern => marking('POST|DELETE', pattern, method => ({ favorite: method === 'POST' }))),
    ...['/userplayeditems/:id', '/users/:user/playeditems/:id'].map(pattern => marking('POST|DELETE', pattern, method => ({ watched: method === 'POST' }))),
    ...['/useritems/:id/rating', '/users/:user/items/:id/rating'].map(pattern => marking('POST|DELETE', pattern, (method, query) => ({ liked: method === 'POST' ? query.get('likes') !== 'false' : null }))),

    ...['/userviews', '/users/:user/views'].map(pattern => answer('GET', pattern, () => ({ Items: [recentView, musicView], TotalRecordCount: 2, StartIndex: 0 }))),
    ...['/useritems/resume', '/users/:user/items/resume'].map(pattern => route('GET', pattern, async ctx => {
      const user = users.userFor(ctx.req, ctx.query)
      const types = ctx.query.getAll('mediatypes').join(',').toLowerCase()
      const films = user && (!types || types.includes('video')) ? listOf(history.resume(user.id)) : []
      const audio = user && types.includes('audio') ? await music.resume(user.id) : []
      json(ctx.res, 200, page<Item | MusicEntry>([...films, ...audio], ctx.query, render(user)))
    })),
    answer('GET', '/shows/nextup', none),
    ...['/items/latest', '/users/:user/items/latest'].map(pattern => route('GET', pattern, async ({ req, res, query }) => {
      const user = users.userFor(req, query)
      if (music.wantsLatest(query)) return json(res, 200, (await music.latest()).map(render(user)))
      json(res, 200, wantsMovies(query) ? (await recent()).map(render(user)) : [])
    })),
    ...['/items', '/users/:user/items'].map(pattern => route('GET', pattern, async ({ req, res, query }) => {
      const user = users.userFor(req, query)
      const term = query.get('searchterm')?.trim()
      const ids = query.getAll('ids').join(',').split(',').filter(Boolean)
      const inRecent = plain(query.get('parentid') ?? '') === RECENT_ID
      let list: Array<Item | MusicEntry> = []
      if (ids.length) {
        for (const id of ids) list.push(items.get(plain(id)) ?? await music.entry(id) ?? found(id))
      } else {
        if (wantsMovies(query) && (inRecent || !await music.owns(query))) {
          // Apps search once per item type; only the movie search reaches the indexers
          const favorites = query.get('isfavorite') === 'true' || query.getAll('filters').join(',').toLowerCase().includes('isfavorite')
          if (favorites) list = user ? listOf(history.favorites(user.id).filter(w => w.work.startsWith('name:'))) : []
          else if (term) list = keep(groupReleases((await search.search(term, null)).results.filter(r => !r.format.audioOnly)))
          else if (inRecent) list = await recent()
        }
        if (!inRecent) list = list.concat(await music.list(query, user?.id ?? null))
      }
      json(res, 200, page(list, query, render(user)))
    })),
    // Asked for around a title, during playback and by music apps; magplay has none of them
    ...['/items/:id/similar', '/items/:id/intros', '/items/:id/instantmix', '/mediasegments/:id', '/artists', '/artists/albumartists', '/genres', '/musicgenres'].map(pattern => answer('GET', pattern, none)),
    ...['/items/:id', '/users/:user/items/:id'].map(pattern => route('GET', pattern, async ({ req, res, params, query }) => {
      const { id } = params as { id: string }
      if (plain(id) === RECENT_ID || plain(id) === MUSIC_ID) return json(res, 200, plain(id) === MUSIC_ID ? musicView : recentView)
      const user = users.userFor(req, query)
      const entry = items.has(plain(id)) ? null : await music.entry(id)
      json(res, 200, entry ? await music.detail(user?.id ?? null, entry) : dto(user)(found(id), true))
    })),
    // Only music has pictures, and only from the torrent itself
    route('GET', '/items/:id/images/:type/:index?', async ({ req, res, params }) => {
      if (params.type !== 'primary' || !await music.picture(params.id, req, res)) throw new HttpError(404, 'No picture')
    }),
    // "stream", "stream.flac" or "universal": the file as it is, with Range
    route('GET|HEAD', '/audio/:id/:file', ({ req, res, params, query }) => music.stream(params.id, params.file, query, req, res)),

    // Asking how to play a version is what joins its torrent
    route('GET|POST', '/items/:id/playbackinfo', async ({ req, res, params, query }) => {
      const body: Record<string, unknown> = req.method === 'POST' ? await readJson(req) : {}
      const track = items.has(plain(params.id)) ? null : await music.entry(params.id)
      if (track) return json(res, 200, await music.playbackInfo(track))
      const item = found(params.id)
      const wanted = typeof body.MediaSourceId === 'string' ? body.MediaSourceId : query.get('mediasourceid')
      const release = releaseOf(item, wanted)
      const file = await video(item, release)
      const probe = await play.probe(file.ih, file.idx).catch((err: unknown) => {
        logger.warn('jellyfin.probe.failed', { reason: err instanceof Error ? err.name : 'unknown' })
        return null
      })
      remember(playing, playingKey(item, release.id), { ih: file.ih, idx: file.idx, duration: probe?.duration ?? null })
      const source = mediaSource({ ...release, size: file.size }, probe, file.name.split('.').pop()?.toLowerCase())
      json(res, 200, { MediaSources: [source], PlaySessionId: hexId(`${release.id}:${Date.now()}`) })
    }),
    // "stream" or "stream.mkv": the file as it is, with Range
    route('GET|HEAD', '/videos/:id/:file', async ({ req, res, params, query }) => {
      if (!/^stream(\.\w+)?$/.test(params.file)) throw new HttpError(404, 'Only direct play is supported')
      const item = found(params.id)
      const release = releaseOf(item, query.get('mediasourceid'))
      // A player asks for many ranges; only the first needs the torrent looked up and the file recorded
      const file = playing.get(playingKey(item, release.id)) ?? await video(item, release)
      await serveRaw(req, res, engine, file.ih, file.idx, { download: false })
    }),
  ]
}
