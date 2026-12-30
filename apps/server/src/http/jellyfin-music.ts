// The Music view of the Jellyfin API: cached audio torrents and music search results as albums, their audio files as
// tracks. Lists are built from torrent and file names, so opening one reads no file; tags are read for a played track.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendCached } from '@magplay/http-kit'
import type { Logger } from '@magplay/observability'
import type { TorrentEngine } from '@magplay/torrent-engine'
import { progressEntry, RESUME_AUDIO_S } from '@magplay/api-contract'
import type { ProbeResult, SearchResult } from '@magplay/api-contract'
import type { History } from '../services/history.ts'
import type { Play } from '../services/play.ts'
import type { SearchService } from '../services/search.ts'
import { addTorrent } from '../services/torrents.ts'
import { parseTitle } from '../services/works.ts'
import type { Release, Work } from '../services/works.ts'
import { HttpError } from './errors.ts'
import { hexId, mediaSource, plain, remember, SERVER_ID, TICKS_PER_SECOND, userData } from './jellyfin-shared.ts'
import { SANDBOX_CSP, serveRaw } from './media.ts'

export const MUSIC_ID = hexId('magplay-music')
/** The category of music in the sources' searches. */
const MUSIC_CATEGORY = '3000'
const TRACKS_KEPT = 5000
const CACHED_SCANNED = 200
const PICTURE_BYTES = 10 * 1024 ** 2
const PICTURE_TIMEOUT_MS = 30_000
const IMAGE_EXT = /\.(jpe?g|png|webp|gif)$/i
const COVER_NAME = /(^|\/)(cover|folder|front)\.\w+$/i

export const musicView = {
  Name: 'Music',
  ServerId: SERVER_ID,
  Id: MUSIC_ID,
  Type: 'CollectionFolder',
  CollectionType: 'music',
  MediaType: 'Unknown',
  IsFolder: true,
  ImageTags: {},
  BackdropImageTags: [],
  UserData: userData(MUSIC_ID),
}

interface TorrentFile { idx: number, path: string }
interface Album {
  kind: 'album'
  id: string
  /** Its work: what favorites and marks are kept under. */
  key: string
  name: string
  artist: string | null
  year: number | null
  release: Release
  /** The audio files in track order, once known. */
  files: Array<TorrentFile & { size?: number }> | null
  /** The pictures in the torrent, once it has been opened. */
  images: TorrentFile[] | null
}
interface Track {
  kind: 'track'
  id: string
  key: string
  album: Album
  ih: string
  idx: number
  path: string
  size: number | undefined
  disc: number
  number: number | undefined
}
export type MusicEntry = Album | Track

/** "Album/01 - Song_Name.mp3" → "01 - Song Name", as the web page names it (apps/client/src/lib/naming.ts). */
const trackName = (path: string): string => (path.split('/').pop() ?? path).replace(/(?<=.)\.[^.]+$/, '').replace(/_+/g, ' ').trim()
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const extension = (path: string): string => path.split('.').pop()!.toLowerCase()
const discOf = (path: string): number => Number(/(?:^|[^a-z])(?:cd|disc|disk)[ ._-]*(\d{1,2})(?!\d)[^/]*\//i.exec(path)?.[1] ?? 1)

/** "Artist - Album (2024) [FLAC]" → its parts. */
function albumName (label: string): { name: string, artist: string | null, year: number | null } {
  const { name, year } = parseTitle(label)
  const title = name.replace(/(\s*[[({][^\])}]*[\])}]?)+$/, '').trim() || name
  const split = title.indexOf(' - ')
  return split > 0 ? { artist: title.slice(0, split).trim(), name: title.slice(split + 3).trim(), year } : { artist: null, name: title, year }
}

/** The cover among a torrent's pictures for files in `folder`: a named one or the only one, the closest first. */
function coverIn (images: readonly TorrentFile[], folder: string): TorrentFile | undefined {
  const of = (list: readonly TorrentFile[]): TorrentFile | undefined => list.find(i => COVER_NAME.test(i.path)) ?? (list.length === 1 ? list[0] : undefined)
  return of(images.filter(i => folderOf(i.path) === folder)) ?? of(images.filter(i => !folderOf(i.path))) ?? of(images) ?? images.find(i => COVER_NAME.test(i.path))
}

function imageType (data: Buffer): string | null {
  const head = data.toString('latin1', 0, 12)
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif'
  return head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'image/webp' : null
}

/** The container as Jellyfin names it: what the file holds, whatever its name says. */
function containerOf (path: string, probe: ProbeResult | undefined): string {
  const ext = extension(path)
  const found = probe?.container
  if (!found) return ext
  if (found === 'mp4' || found === 'mov') return ext === 'm4a' || ext === 'm4b' ? ext : 'mp4'
  return found === 'wave' ? 'wav' : found === 'adts' ? 'aac' : found
}

/** Every name a client may know this container by. */
function containerNames (container: string, codec: string | undefined): string[] {
  if (container === 'mp4' || container === 'm4a' || container === 'm4b') return ['mp4', 'm4a', 'm4b']
  if (container === 'ogg' || container === 'oga' || container === 'opus') return ['ogg', 'oga', ...(codec === 'opus' || container === 'opus' ? ['opus'] : [])]
  return [container]
}

const list = (query: URLSearchParams, name: string): string[] => query.getAll(name).join(',').toLowerCase().split(',').filter(Boolean)

/** Which of albums and tracks a request names: undefined when it names no types at all. */
function wanted (query: URLSearchParams): { albums: boolean, tracks: boolean } | undefined {
  const included = list(query, 'includeitemtypes')
  if (!included.length) return undefined
  const excluded = list(query, 'excludeitemtypes')
  const has = (type: string): boolean => included.includes(type) && !excluded.includes(type)
  return { albums: has('musicalbum'), tracks: has('audio') }
}

export interface MusicDeps {
  engine: TorrentEngine
  search: SearchService
  play: Pick<Play, 'probe' | 'art'>
  history: History
  logger: Logger
}

export function createMusic ({ engine, search, play, history, logger }: MusicDeps) {
  // Listed albums and tracks, so that an app can ask for them by id, and what playing a track has told. Oldest first out.
  const albums = new Map<string, Album>()
  const tracks = new Map<string, Track>()
  const probes = new Map<string, ProbeResult>()

  function albumOf (release: Release, key = `album:${release.infoHash ?? release.magnet ?? release.linkId}`): Album {
    const id = hexId(key)
    const album = albums.get(id) ?? { kind: 'album', id, key, ...albumName(release.label), release, files: null, images: null }
    remember(albums, id, album)
    return album
  }

  function trackOf (album: Album, { idx, path, size }: TorrentFile & { size?: number }, position?: number): Track {
    const ih = album.release.infoHash!
    const key = `track:${ih}:${idx}`
    const id = hexId(key)
    const file = trackName(path)
    // "1-03 Song" numbers the disc too
    const both = /^(\d)-(\d\d)(?!\d)/.exec(file)
    const number = Number(both?.[2] ?? /^\d{1,3}(?!\d)/.exec(file)?.[0]) || position
    const track: Track = { kind: 'track', id, key, album, ih, idx, path, size: size ?? tracks.get(id)?.size, disc: both ? Number(both[1]) : discOf(path), number }
    remember(tracks, id, track, TRACKS_KEPT)
    return track
  }

  function tracksOf (album: Album): Track[] {
    const onDisc = new Map<number, number>()
    return (album.files ?? []).map(file => {
      const disc = discOf(file.path)
      onDisc.set(disc, (onDisc.get(disc) ?? 0) + 1)
      return trackOf(album, file, onDisc.get(disc))
    })
  }

  /** The album's tracks. Reading the file list joins a torrent that isn't cached yet. */
  async function open (album: Album): Promise<Track[]> {
    if (!album.images) {
      const { infoHash, magnet, linkId } = album.release
      const torrent = await addTorrent(engine, search, { ...(infoHash && { infoHash }), ...(magnet && { magnet }), ...(linkId && { linkId }) })
      album.release.infoHash = torrent.infoHash
      album.files = torrent.files.filter(f => f.isAudio).map(({ idx, name, size }) => ({ idx, path: name, size }))
      album.images = torrent.files.filter(f => IMAGE_EXT.test(f.name) && f.size <= PICTURE_BYTES).map(({ idx, name }) => ({ idx, path: name }))
    }
    return tracksOf(album)
  }

  /** The cached torrents that hold only audio, the latest used first. Their file names are known without opening them. */
  async function cached (): Promise<Album[]> {
    return (await engine.recent(CACHED_SCANNED)).flatMap(t => {
      if (!t.playable[0]?.isAudio) return []
      const album = albumOf({ id: t.infoHash, label: t.name ?? t.infoHash, size: t.length, infoHash: t.infoHash, magnet: null, linkId: null })
      album.files ??= t.playable.map(({ idx, name }) => ({ idx, path: name }))
      return [album]
    })
  }

  /** A listed album or track, or a cached one asked for after a restart. */
  async function entry (rawId: string): Promise<MusicEntry | null> {
    const id = plain(rawId)
    if (!/^[0-9a-f]{32}$/.test(id)) return null
    const known = tracks.get(id) ?? albums.get(id)
    if (known) return known
    for (const album of await cached()) tracksOf(album)
    return tracks.get(id) ?? albums.get(id) ?? null
  }

  async function track (id: string): Promise<Track> {
    const found = await entry(id)
    if (found?.kind !== 'track') throw new HttpError(404, 'Unknown track: open its album again')
    return found
  }

  const probeKey = (t: Track): string => `${t.ih}:${t.idx}`
  /** Reads the start of the file, so only for a track being played. */
  async function probe (t: Track): Promise<ProbeResult | undefined> {
    const known = probes.get(probeKey(t))
    if (known) return known
    const result = await play.probe(t.ih, t.idx).catch((err: unknown) => {
      logger.warn('jellyfin.probe.failed', { reason: err instanceof Error ? err.name : 'unknown' })
      return undefined
    })
    if (result) remember(probes, probeKey(t), result, TRACKS_KEPT)
    return result
  }

  const artistOf = (album: Album): string | null => {
    for (const file of album.files ?? []) {
      const tags = probes.get(`${album.release.infoHash}:${file.idx}`)?.tags
      const artist = tags?.albumArtist ?? tags?.artist
      if (artist) return artist
    }
    return album.artist
  }
  const albumImage = (album: Album): { tag: string, file?: TorrentFile, track?: number } | null => {
    const file = album.images && coverIn(album.images, '')
    if (file) return { tag: hexId(`image:${album.id}:${file.idx}`), file }
    const embedded = (album.files ?? []).find(f => probes.get(`${album.release.infoHash}:${f.idx}`)?.tags?.picture)
    return embedded ? { tag: hexId(`art:${album.id}:${embedded.idx}`), track: embedded.idx } : null
  }
  const trackImage = (t: Track): ReturnType<typeof albumImage> => {
    const file = t.album.images && coverIn(t.album.images, folderOf(t.path))
    if (file) return { tag: hexId(`image:${t.album.id}:${file.idx}`), file }
    return probes.get(probeKey(t))?.tags?.picture ? { tag: hexId(`art:${t.album.id}:${t.idx}`), track: t.idx } : albumImage(t.album)
  }

  function albumDto (userId: string | null, album: Album): object {
    const artist = artistOf(album)
    const image = albumImage(album)
    return {
      Name: album.name,
      ServerId: SERVER_ID,
      Id: album.id,
      Type: 'MusicAlbum',
      MediaType: 'Unknown',
      IsFolder: true,
      ParentId: MUSIC_ID,
      LocationType: 'FileSystem',
      PlayAccess: 'Full',
      AlbumArtist: artist ?? undefined,
      AlbumArtists: [],
      Artists: artist ? [artist] : [],
      ArtistItems: [],
      ProductionYear: album.year ?? undefined,
      ChildCount: album.files?.length,
      SongCount: album.files?.length,
      ImageTags: image ? { Primary: image.tag } : {},
      BackdropImageTags: [],
      UserData: userData(album.id, userId ? history.state(userId, album.key) : undefined),
    }
  }

  function trackDto (userId: string | null, t: Track, detailed = false): object {
    const probed = probes.get(probeKey(t))
    const tags = probed?.tags
    const state = userId ? history.state(userId, t.key, [], t) : undefined
    const duration = probed?.duration ?? state?.duration
    const artist = tags?.artist ?? artistOf(t.album)
    const albumArtist = tags?.albumArtist ?? artistOf(t.album)
    const image = trackImage(t)
    const album = albumImage(t.album)
    return {
      Name: tags?.title ?? trackName(t.path),
      ServerId: SERVER_ID,
      Id: t.id,
      Type: 'Audio',
      MediaType: 'Audio',
      IsFolder: false,
      ParentId: t.album.id,
      LocationType: 'FileSystem',
      PlayAccess: 'Full',
      Album: t.album.name,
      AlbumId: t.album.id,
      AlbumArtist: albumArtist ?? undefined,
      AlbumArtists: [],
      Artists: artist ? [artist] : [],
      ArtistItems: [],
      IndexNumber: tags?.track ?? t.number,
      ParentIndexNumber: t.disc,
      ProductionYear: t.album.year ?? undefined,
      RunTimeTicks: duration ? Math.round(duration * TICKS_PER_SECOND) : undefined,
      Container: containerOf(t.path, probed),
      ImageTags: image ? { Primary: image.tag } : {},
      AlbumPrimaryImageTag: album?.tag,
      BackdropImageTags: [],
      // A song starts from the beginning; only long audio resumes
      UserData: userData(t.id, state && { ...state, position: (duration ?? 0) >= RESUME_AUDIO_S ? state.position : 0 }),
      ...(detailed && { MediaSources: [source(t)], MediaStreams: [] }),
    }
  }

  const source = (t: Track, probed = probes.get(probeKey(t))): object => ({
    ...mediaSource({ id: t.id, label: trackName(t.path), size: t.size ?? null, infoHash: t.ih, magnet: null, linkId: null }, probed, containerOf(t.path, probed)),
    Bitrate: t.size && probed?.duration ? Math.round(t.size * 8 / probed.duration) : undefined,
    DefaultAudioStreamIndex: probed ? 0 : undefined,
  })

  const dto = (userId: string | null, found: MusicEntry): object => found.kind === 'album' ? albumDto(userId, found) : trackDto(userId, found)

  /** The work an album or track is kept under, with enough to list it again after a restart. */
  const workOf = (found: MusicEntry): Work => found.kind === 'album'
    ? { work: found.key, name: found.name, year: found.year, releases: [found.release] }
    : { work: found.key, name: found.path, year: found.album.year, releases: [found.album.release] }

  function favorites (userId: string, albumsToo: boolean, tracksToo: boolean): MusicEntry[] {
    return history.favorites(userId).flatMap(({ work, name, releases: [release] }): MusicEntry[] => {
      if (!release) return []
      if (albumsToo && work.startsWith('album:')) return [albumOf(release, work)]
      if (tracksToo && work.startsWith('track:')) return [trackOf(albumOf(release), { idx: Number(work.split(':')[2]), path: name })]
      return []
    })
  }

  /** Releases of a music search, each its own album: editions differ in their tracks. */
  const found = (results: readonly SearchResult[]): Album[] => [...new Set(results.flatMap(({ title, size, infoHash, magnet, linkId }) =>
    infoHash ?? magnet ?? linkId ? [albumOf({ id: hexId(`release:${infoHash ?? magnet ?? linkId}`), label: title, size, infoHash, magnet, linkId })] : []))]

  return {
    entry,
    dto,
    latest: cached,
    wantsLatest (query: URLSearchParams): boolean {
      const types = wanted(query)
      return plain(query.get('parentid') ?? '') === MUSIC_ID || (!!types && (types.albums || types.tracks))
    },
    /** Whether a list is about music alone, so that no film belongs in it. */
    async owns (query: URLSearchParams): Promise<boolean> {
      const parent = plain(query.get('parentid') ?? '')
      return parent === MUSIC_ID || query.has('albumids') || (!!parent && !!await entry(parent))
    },
    async list (query: URLSearchParams, userId: string | null): Promise<MusicEntry[]> {
      // No artists or genres are known, so nothing is by one
      if (['artistids', 'albumartistids', 'contributingartistids', 'genreids', 'genres'].some(name => query.has(name))) return []
      const types = wanted(query)
      const parent = plain(query.get('parentid') ?? '')
      const albumIds = list(query, 'albumids')
      const parentEntry = parent && parent !== MUSIC_ID ? await entry(parent) : null
      const asked = parentEntry?.kind === 'album' ? [parent] : albumIds
      if (asked.length) {
        if (types && !types.tracks) return []
        const children: Track[] = []
        for (const id of asked) {
          const album = await entry(id)
          if (album?.kind === 'album') children.push(...await open(album))
        }
        return children
      }
      const inMusic = parent === MUSIC_ID
      const albumsToo = types ? types.albums : inMusic
      const tracksToo = !!types?.tracks
      if (!albumsToo && !tracksToo) return []
      if (query.get('isfavorite') === 'true' || list(query, 'filters').includes('isfavorite')) return userId ? favorites(userId, albumsToo, tracksToo) : []
      const term = query.get('searchterm')?.trim()
      // Releases are all albums: which tracks they hold isn't known before they are opened
      if (term) return found((await search.search(term, MUSIC_CATEGORY)).results)
      return albumsToo ? cached() : (await cached()).flatMap(tracksOf)
    },
    async detail (userId: string | null, found: MusicEntry): Promise<object> {
      if (found.kind === 'track') return trackDto(userId, found, true)
      await open(found)
      return albumDto(userId, found)
    },
    mark (userId: string, found: MusicEntry, marks: Parameters<History['mark']>[2]): object {
      // Marking an album as played marks the tracks it is known to have
      const all = found.kind === 'album' && marks.watched !== undefined && found.release.infoHash ? [found, ...tracksOf(found)] : [found]
      for (const one of all) {
        history.keep(workOf(one))
        history.mark(userId, one.key, one === found ? marks : { watched: marks.watched! })
      }
      return userData(found.id, found.kind === 'album' ? history.state(userId, found.key) : history.state(userId, found.key, [], found))
    },
    /** Saves where a track is. False when the id is no track. */
    async report (userId: string, id: string, position: number): Promise<boolean> {
      const t = await entry(id)
      if (t?.kind !== 'track') return false
      // As for films, the first seconds aren't saved
      if (!(position >= 5)) return true
      const update = progressEntry(position, (await probe(t))?.duration)
      if (update) {
        history.seeOther(t.ih, t.idx)
        history.save(userId, t.ih, t.idx, update)
      }
      return true
    },
    async resume (userId: string): Promise<Track[]> {
      const left = history.unfinished(userId, RESUME_AUDIO_S)
      if (!left.length) return []
      const byHash = new Map((await cached()).map(album => [album.release.infoHash, album]))
      return left.flatMap(({ ih, idx }) => {
        const album = byHash.get(ih)
        const t = album && tracksOf(album).find(t => t.idx === idx)
        return t && history.state(userId, t.key, [], t).position ? [t] : []
      })
    },
    async playbackInfo (found: MusicEntry): Promise<object> {
      if (found.kind !== 'track') throw new HttpError(404, 'Only tracks play')
      // The size and the cover come with the torrent's file list
      await open(found.album)
      const t = tracks.get(found.id) ?? found
      return { MediaSources: [source(t, await probe(t))], PlaySessionId: hexId(`${t.id}:${Date.now()}`) }
    },
    /** The file as it is. A client that says it can't take it gets an error, as nothing converts audio. */
    async stream (id: string, name: string, query: URLSearchParams, req: IncomingMessage, res: ServerResponse): Promise<void> {
      const match = /^(universal|stream(?:\.(\w+))?)$/.exec(name.toLowerCase())
      if (!match) throw new HttpError(404, 'Only direct play is supported')
      const t = await track(id)
      // What the client can take: a list of "container|codec|codec" for universal, else the one asked for unless static
      const accepted = match[1] === 'universal'
        ? list(query, 'container')
        : query.get('static') === 'true' ? [] : list(query, 'container').concat(match[2] ?? [])
      if (accepted.length) {
        const entries = accepted.map(a => a.split('|'))
        let container = containerOf(t.path, probes.get(probeKey(t)))
        const fits = (codec?: string): boolean => entries.some(([c, ...codecs]) => containerNames(container, codec).includes(c!) && (!codecs.length || !codec || codecs.includes(codec)))
        // Read the file only when its name alone can't settle it
        if (!entries.some(([c, ...codecs]) => !codecs.length && containerNames(container, undefined).includes(c!))) {
          const probed = await probe(t)
          container = containerOf(t.path, probed)
          if (!fits(probed?.audio[0]?.codec)) throw new HttpError(415, `magplay doesn’t convert audio, and this file is ${[container, probed?.audio[0]?.codec].filter(Boolean).join(' ')}`)
        }
      }
      history.seeOther(t.ih, t.idx)
      await serveRaw(req, res, engine, t.ih, t.idx, { download: false })
    },
    /** Sends the album's or track's picture. False when it has none that is really an image. */
    async picture (id: string, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
      const of = await entry(id)
      if (!of) return false
      const image = of.kind === 'album' ? albumImage(of) : trackImage(of)
      if (!image) return false
      const album = of.kind === 'album' ? of : of.album
      const ih = album.release.infoHash!
      let picture: { data: Buffer, type: string } | null = null
      if (image.file) {
        const file = await engine.file(ih, image.file.idx)
        if (file.length <= PICTURE_BYTES) {
          const release = engine.openStream(ih)
          const gone = new AbortController()
          const abort = (): void => gone.abort()
          res.once('close', abort)
          try {
            const chunks: Uint8Array[] = []
            for await (const chunk of file.read(0, file.length - 1, AbortSignal.any([gone.signal, AbortSignal.timeout(PICTURE_TIMEOUT_MS)]))) chunks.push(chunk)
            const data = Buffer.concat(chunks)
            const type = imageType(data)
            if (type) picture = { data, type }
          } finally {
            res.off('close', abort)
            release()
          }
        }
      } else {
        const art = await play.art(ih, image.track!)
        const data = art && Buffer.from(art.data)
        const type = data && imageType(data)
        if (data && type) picture = { data, type }
      }
      if (!picture) return false
      const headers = { 'Content-Type': picture.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': SANDBOX_CSP }
      sendCached(req, res, picture.data, headers, 'private, max-age=3600, must-revalidate')
      return true
    },
  }
}
