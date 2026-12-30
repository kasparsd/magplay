export type PlaybackEffort = 'direct' | 'remux' | 'transcode'

/** What a release name says about its format, for estimating playback and filtering. Null or empty: the name doesn't say. */
export interface ReleaseFormat {
  resolution: '2160p' | '1440p' | '1080p' | '720p' | 'sd' | null
  /** 'other' is a format no browser plays, such as XviD. */
  video: 'h264' | 'hevc' | 'vp9' | 'av1' | 'other' | null
  tenBit: boolean
  audio: Array<'aac' | 'ac3' | 'eac3' | 'dts' | 'truehd'>
  /** From a file extension in the name. */
  container: 'mp4' | 'webm' | 'matroska' | 'mpegts' | 'other' | null
  /** Set when the name states an audio file format and nothing about video; the fields about video are then empty. */
  audioOnly: 'mp3' | 'aac' | 'flac' | 'opus' | 'ogg' | 'alac' | null
}

// GET /api/search and the torrent endpoints: POST /api/torrents, GET /api/torrents/:ih, GET /api/recent.

/** One merged result. Download links stay on the server; `linkId` adds the torrent by it. */
export interface SearchResult {
  title: string
  /** 40-char lowercase hex. */
  infoHash: string | null
  magnet: string | null
  linkId: string | null
  /** Bytes. */
  size: number | null
  seeders: number | null
  /** Where it was found, e.g. ["Prowlarr/ExampleIndexer"]. */
  sources: string[]
  badges: string[]
  /** A guess whether the browser plays it without ffmpeg work. */
  likelyDirect: boolean
  /** Relative ffmpeg effort to make it playable, or null when the name doesn't say. */
  playbackEffort: PlaybackEffort | null
  format: ReleaseFormat
  /** A note for programs and archives, or a warning from a file list seen earlier. */
  warning: string | null
}

export type SourceReport =
  /** `truncated`: the source returned as many results as were asked for, so it may have more. */
  | { name: string, ok: true, count: number, ms: number, truncated?: true }
  | { name: string, ok: false, error: string, ms: number }

/** GET /api/search?q&cat. A magnet link or bare v1 info hash returns one result without querying sources. */
export interface SearchResponse {
  results: SearchResult[]
  sources: SourceReport[]
}

/** POST /api/torrents: one of the three. */
export interface AddTorrentRequest {
  infoHash?: string
  magnet?: string
  linkId?: string
}

export interface TorrentFileInfo {
  idx: number
  name: string
  /** Bytes. */
  size: number
  isVideo: boolean
  isAudio: boolean
  isSub: boolean
  isProgram: boolean
  season: number | null
  episode: number | null
}

/** POST /api/torrents and GET /api/torrents/:ih. */
export interface TorrentInfo {
  infoHash: string
  name: string
  files: TorrentFileInfo[]
  warning: string | null
}

/** GET /api/recent: torrents in the cache, most recently used first. */
export interface RecentTorrent {
  infoHash: string
  name: string | null
  /** Bytes, from the metadata. */
  length: number | null
  /** ms since the epoch. */
  lastUsed: number
  /** Bytes on the server's disk. */
  onDisk: number
  /** As on a search result, so a torrent is labelled the same wherever it is listed. */
  badges: string[]
  likelyDirect: boolean
  playbackEffort: PlaybackEffort | null
  format: ReleaseFormat
  warning: string | null
}
