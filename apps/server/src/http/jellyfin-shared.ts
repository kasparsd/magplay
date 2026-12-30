// What the film and music halves of the Jellyfin API share: ids, the answer shapes of items and sources, and bounded maps.
import { createHash } from 'node:crypto'
import type { ProbeResult } from '@magplay/api-contract'
import type { WorkState } from '../services/history.ts'
import type { Release } from '../services/works.ts'

export const ITEMS_KEPT = 500
export const TICKS_PER_SECOND = 10_000_000

/** 32 hex characters, the shape of Jellyfin's ids. */
export const hexId = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 32)
export const SERVER_ID = hexId('magplay-server')
export const plain = (id: string): string => id.replaceAll('-', '').toLowerCase()

const UNWATCHED: WorkState = { watched: false, playCount: 0, lastPlayed: null, position: 0, duration: null, favorite: false, liked: null, rating: null, hidden: false }

export const userData = (id: string, state: WorkState = UNWATCHED): object => ({
  PlaybackPositionTicks: Math.round(state.position * TICKS_PER_SECOND),
  PlayedPercentage: state.position && state.duration ? Math.min(100, state.position / state.duration * 100) : undefined,
  PlayCount: state.playCount,
  IsFavorite: state.favorite,
  Likes: state.liked ?? undefined,
  Rating: state.rating ?? undefined,
  LastPlayedDate: state.lastPlayed ? new Date(state.lastPlayed).toISOString() : undefined,
  Played: state.watched,
  Key: id,
  ItemId: id,
})

export const mediaSource = (release: Release, probe: ProbeResult | null = null, container?: string): object => ({
  Protocol: 'File',
  Id: release.id,
  Type: 'Default',
  Name: release.label,
  Size: release.size ?? 0,
  ETag: release.id,
  Container: container,
  RunTimeTicks: probe?.duration ? Math.round(probe.duration * TICKS_PER_SECOND) : undefined,
  IsRemote: false,
  ReadAtNativeFramerate: false,
  IgnoreDts: false,
  IgnoreIndex: false,
  GenPtsInput: false,
  SupportsTranscoding: false,
  SupportsDirectStream: true,
  SupportsDirectPlay: true,
  IsInfiniteStream: false,
  UseMostCompatibleTranscodingProfile: false,
  RequiresOpening: false,
  RequiresClosing: false,
  RequiresLooping: false,
  SupportsProbing: true,
  HasSegments: false,
  MediaStreams: probe ? mediaStreams(probe) : [],
  MediaAttachments: [],
  Formats: [],
  RequiredHttpHeaders: {},
  TranscodingSubProtocol: 'http',
})

/** Jellyfin counts streams across the whole file; video comes first, then audio, then subtitles. */
function mediaStreams ({ video, audio, subtitles }: ProbeResult): object[] {
  const tracks = [
    ...(video ? [{ Type: 'Video', Codec: video.codec, Profile: video.profile, Width: video.width, Height: video.height, BitDepth: video.bitDepth, IsDefault: true }] : []),
    ...audio.map(a => ({ Type: 'Audio', Codec: a.codec, Channels: a.channels, Language: a.language, Title: a.title, IsDefault: a.default })),
    ...subtitles.map(s => ({ Type: 'Subtitle', Codec: s.codec, Language: s.language, Title: s.title, IsDefault: false })),
  ]
  return tracks.map((track, Index) => ({
    ...track,
    Index,
    DisplayTitle: [track.Type === 'Video' ? undefined : 'Language' in track && track.Language, track.Codec.toUpperCase()].filter(Boolean).join(' '),
    IsForced: false,
    IsHearingImpaired: false,
    IsOriginal: false,
    IsInterlaced: false,
    IsExternal: false,
    IsTextSubtitleStream: false,
    SupportsExternalStream: false,
    VideoRange: 'Unknown',
    VideoRangeType: 'Unknown',
    AudioSpatialFormat: 'None',
  }))
}

export const page = <T>(all: T[], query: URLSearchParams, dto: (entry: T) => object): object => {
  const start = Number(query.get('startindex')) || 0
  const limit = Number(query.get('limit')) || all.length
  return { Items: all.slice(start, start + limit).map(entry => dto(entry)), TotalRecordCount: all.length, StartIndex: start }
}

/** Sets an entry as the newest, dropping the oldest past `kept`. */
export function remember<T> (map: Map<string, T>, key: string, value: T, kept = ITEMS_KEPT): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > kept) map.delete(map.keys().next().value!)
}
