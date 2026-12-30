// Wire contracts for the server JSON API, shared by apps/server (handlers) and
// apps/client (pages). Mostly types; the settings schema and its validate() and the
// status level helpers also run, on both sides, so they stay free of Node and DOM APIs.

export * from './settings.ts'
export * from './status.ts'
export * from './redact.ts'
export type * from './search.ts'
export type * from './explore.ts'
export * from './progress.ts'
export * from './users.ts'

/** Codecs the browser reports support for and the server's playback decision reads, in one list for both sides. */
export const VIDEO_CODEC_KEYS = ['h264', 'hevc', 'vp9', 'av1'] as const
export const AUDIO_CODEC_KEYS = ['aac', 'ac3', 'eac3', 'opus', 'flac'] as const
/**
 * What the browser can play as an audio file of its own: Ogg, and ALAC in MP4. These files play directly and are never
 * repackaged, so unlike the keys above they say nothing about Media Source Extensions.
 */
export const AUDIO_FILE_KEYS = ['ogg', 'alac'] as const
export const CODEC_KEYS = [...VIDEO_CODEC_KEYS, ...AUDIO_CODEC_KEYS, ...AUDIO_FILE_KEYS] as const
export type VideoCodecKey = typeof VIDEO_CODEC_KEYS[number]
export type AudioCodecKey = typeof AUDIO_CODEC_KEYS[number]
export type AudioFileKey = typeof AUDIO_FILE_KEYS[number]
export type CodecKey = typeof CODEC_KEYS[number]

export type BrowserCapabilities = Record<CodecKey, boolean>

export interface VideoTrack {
  codec: string
  tag: string
  profile: string | null
  /** Coded size in pixels. */
  width: number
  height: number
  /** Pixel (sample) aspect ratio, 1 for square pixels. Display aspect is width × sampleAspect / height. */
  sampleAspect: number
  bitDepth: number
}

export interface AudioTrack {
  index: number
  codec: string
  channels: number
  language: string | null
  title: string | null
  default: boolean
}

export interface SubtitleTrack {
  index: number
  codec: string
  language: string | null
  title: string | null
  text: boolean
}

/** Tags read from an audio file. */
export interface MediaTags {
  title: string | null
  artist: string | null
  album: string | null
  albumArtist: string | null
  /** Position on the album. */
  track: number | null
  /** Whether a picture is embedded in the file. */
  picture: boolean
}

/**
 * GET /api/probe/:ih/:idx. Track indexes are zero-based within each stream type,
 * not ffmpeg's absolute stream indexes. Missing video is omitted on the wire.
 */
export interface ProbeResult {
  /** Seconds, or unknown. */
  duration: number | null
  /** The file's first timestamp in seconds, over every track (it can be negative or past zero); 0 when unknown. */
  startTime: number
  /** Container id: mp4, mov, matroska, webm, mpegts, or the demuxer's lower-case name. */
  container: string
  isWebm: boolean
  video?: VideoTrack
  /** Omitted when the file has none. */
  tags?: MediaTags
  audio: AudioTrack[]
  subtitles: SubtitleTrack[]
  /** Torrent file indexes, not embedded stream indexes. */
  externalSubtitles: Array<{ idx: number, name: string }>
}

/**
 * POST /api/play. The server chooses direct, browser-remux, remux or transcode from the probe, the reported
 * browser capabilities and whether it has ffmpeg. Every mode plays on the file's own timeline. `start` (seconds
 * in the file) is where server conversion begins for HLS; seeking later needs no new request.
 */
export interface PlayRequest {
  /** Torrent infohash. */
  ih: string
  /** Torrent file index. */
  idx: number
  /** Audio stream index, default 0. */
  audio?: number
  /** Default 0. */
  start?: number
  /** Per-page identifier for replacing the tab's old session. */
  tab?: string
  caps?: Partial<BrowserCapabilities>
  /**
   * Whether this page can repackage a file itself (it has Media Source Extensions).
   * Absent means it can. False when the page has no Media Source Extensions or the viewer turned off
   * `playback.browserConvert`; without ffmpeg the server then repackages and answers `remux`.
   */
  browserRemux?: boolean
}

/** Direct playback has no ffmpeg session or HLS subtitle URLs. */
export interface DirectDecision {
  mode: 'direct'
  reason: string
  duration: number | null
  /** Same-origin /raw URL. */
  url: string
  audio?: never
  session?: never
  subtitles?: never
}

/**
 * The browser reads /raw itself and repackages the file (copying video, converting audio to AAC) for Media Source
 * Extensions. No server session; the timeline is the whole file, like direct playback. Embedded subtitles are not
 * available in this mode; external subtitle files are.
 */
export interface BrowserRemuxDecision {
  mode: 'browser-remux'
  reason: string
  duration: number | null
  /** Same-origin /raw URL. */
  url: string
  /** The audio track to include. */
  audio: number
  session?: never
  subtitles?: never
}

/**
 * HLS playback: a playlist on the file's own timeline, so video.currentTime is the position in the file
 * and seeking is a normal seek. The server converts segments as they are asked for. Files without a
 * keyframe index get a growing playlist instead, seekable only as far as conversion has reached.
 */
export interface HlsDecision {
  mode: 'remux' | 'transcode'
  /** Encoder used for this session. */
  encoder?: string
  reason: string
  /** Whole media duration. */
  duration: number | null
  /** Same-origin /hls/:session/index.m3u8 URL. */
  url: string
  session: string
  /** No keyframe index: the playlist grows from the start and can be seeked only as far as it has been converted. */
  growing: boolean
  /** Embedded text-track indexes and session URLs; cues are on the file's timeline. */
  subtitles: Array<{ index: number, url: string }>
  audio?: never
}

/** POST /api/play success. Client-only `complete` is not part of this response. */
export type PlaybackDecision = DirectDecision | BrowserRemuxDecision | HlsDecision

/** ffmpeg session snapshot included by GET /api/torrents/:ih/status. */
export interface SessionStats {
  id: string
  mode: 'remux' | 'transcode'
  /** Encoder used for this session. */
  encoder?: string
  /** Recent conversion speed relative to real time; null while paused or before there is enough to measure. */
  speed: number | null
  /** Frames per second ffmpeg is producing, from its -progress output. */
  fps: number | null
  /** ffmpeg's share of all CPU cores since the previous poll (0–1, 1 saturates the server), or null where it can't be measured. */
  cpu: number | null
  /** How far the running conversion has got, in seconds on the file's timeline. */
  produced: number
  /** End of the converted, playable stretch holding the player's position (the position itself when none). */
  readyUntil: number
  /** Converted, playable time ranges on the file's timeline. */
  ready: Array<[number, number]>
  /** A growing playlist (no keyframe index): seekable only as far as conversion has reached. */
  growing: boolean
  /** Paused ahead of playback, not the video's play/pause state. */
  paused: boolean
  running: boolean
  /** Finished unsuccessfully; !running alone does not mean failure. */
  failed: boolean
  error: string | null
}

export interface PeerStats {
  address: string | null
  client: string | null
  type?: string
  /** Bytes per second. */
  downloadSpeed: number
  /** Bytes per second. */
  uploadSpeed: number
  /** Bytes. */
  downloaded: number
  /** Bytes. */
  uploaded: number
  /** Fraction of pieces the peer has. */
  share: number
  choking: boolean
}

export type PlaybackPreparation = 'loading-file' | 'probing'

/** What a read of the file is blocked on: the stretch from its first missing byte, and how much of it has arrived. */
export interface ReadWait {
  /** Bytes from the start of the file. */
  offset: number
  forMs: number
  /** Bytes of the stretch received; less than `total` until every piece in it is verified. */
  received: number
  total: number
  /** The stretch starts at the very end of the file, where some containers keep their index. */
  nearEnd: boolean
}

/**
 * GET /api/torrents/:ih/status. Unloaded responses omit torrent statistics.
 * `idx` adds file ranges and keeps the torrent active; `session` and `pos` (the player's
 * position in the file) keep ffmpeg alive and drive its ahead-of-playback throttle. `tab`
 * (the player's id) adds `wait`, measured over `need` bytes. Polling
 * must not be cached or automatically retried by the transport.
 */
export type TorrentStatus = {
  preparation: PlaybackPreparation | null
  /**
   * Bytes per second the browser has been accepting of the polled session's segments; null while unknown. Behind a
   * buffering reverse proxy this measures the proxy, so it can read too high.
   */
  delivery?: number | null
} & ({
  loaded: false
  session: SessionStats | null
} | {
  loaded: true
  activeStreams: number
  session: SessionStats | null
  downloadSpeed: number
  uploadSpeed: number
  downloaded: number
  length: number
  progress: number
  files: Array<{ idx: number, progress: number }>
  peers: PeerStats[]
  file?: { idx: number, progress: number, ranges: Array<[number, number]> }
  wait?: ReadWait | null
})
export type { LogRecord, LogLevel } from './logging.ts'
