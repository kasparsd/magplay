import type { LogRecord, LogLevel } from './logging.ts'
// Status checks: GET /api/status, merged in the client with browser-side checks.

export type StatusLevel = 'ok' | 'warn' | 'error' | 'unknown'

export interface StatusAction {
  label: string
  /** Usually a settings deep link: '/settings#sources'. */
  href: string
}

/** One check's latest result. */
export interface StatusCheck {
  id: string
  label: string
  level: StatusLevel
  /** Required checks must have run and passed before the overall level can be ok. */
  required: boolean
  /** Short value shown on the right: '84 ms', '41.8 GB free'. */
  value?: string
  /** Plain sentence for a problem. */
  message?: string
  action?: StatusAction
  /** When it last ran, ms since the epoch. */
  at?: number
}

/** What the server does for a file the browser can't play as it is. */
export interface PlaybackSupport {
  /** ffmpeg runs, so the server converts audio and containers. Without it, only repackaging happens. */
  serverConversion: boolean
  /** Video is re-encoded when the browser can't decode it. */
  transcoding: boolean
}

export interface StatusSummary {
  level: StatusLevel
  checks: StatusCheck[]
}

/** GET /api/status. */
export interface StatusResponse extends StatusSummary {
  playback: PlaybackSupport
}

const SEVERITY: Record<StatusLevel, number> = { error: 3, warn: 2, unknown: 1, ok: 0 }

/** Sorts worst first, keeping order otherwise. */
export const byLevel = (a: StatusCheck, b: StatusCheck): number => SEVERITY[b.level] - SEVERITY[a.level]

/**
 * The overall level: the worst result. Unknown only counts while a required check hasn't run,
 * so an optional check that was never run (the speed test) doesn't hide a healthy server,
 * and the menu never claims health it hasn't measured.
 */
export function overallLevel (checks: readonly StatusCheck[]): StatusLevel {
  if (checks.some(c => c.level === 'error')) return 'error'
  if (checks.some(c => c.level === 'warn')) return 'warn'
  if (!checks.length || checks.some(c => c.required && c.level === 'unknown')) return 'unknown'
  return 'ok'
}

/** Checks that need a look: warnings and errors. */
export const problems = (checks: readonly StatusCheck[]): StatusCheck[] => checks.filter(c => c.level === 'warn' || c.level === 'error')

/** GET /api/debug. */
/** A busy-slot count or cache size on the Debug page; a limit of 0 means unbounded. */
export interface DebugResource { id: string, label: string, used: number, limit: number, unit?: 'bytes' }

/** What magplay itself uses, without ffmpeg. Rates are averages over `windowS`, and null until there is something to average. */
export interface DebugRuntime {
  windowS: number
  /** Processor cores in use; 1 is one full core. */
  cpuCores: number | null
  /** Those it may use: the host's, or the container's limit, which can be a part of one. */
  availableCores: number
  residentBytes: number
  /** The main thread's JavaScript heap. */
  heapUsedBytes: number
  heapLimitBytes: number
  /** The part of it for new objects. */
  youngBytes: number
  fullCollectionsPerMin: number | null
  /** The built-in index's crawler, per minute; null while it is off. */
  crawler: { queries: number, replies: number, lookups: number, withPeers: number, found: number, metadataFailed: number, seenAgain: number, recounted: number, revived: number } | null
}

export interface DebugInfo {
  version: string
  node: string
  uptimeS: number
  /** ffmpeg's version, or null when it doesn't run (the core image). */
  ffmpeg: string | null
  /** Whether the server converts (remux, transcode, subtitles); otherwise the browser repackages and nothing is re-encoded. */
  serverConversion: boolean
  /** Encoders ffmpeg reports (H.264). */
  encoders?: string[]
  /** Configured transcode encoder setting. */
  transcodeEncoder?: string
  /** Busy slots and limits for each kind of heavy work. */
  resources: DebugResource[]
  runtime: DebugRuntime
  disk: { free: number, size: number, cacheBytes: number, cacheMaxBytes: number } | null
  log: LogRecord[]
  logging: { level: LogLevel | 'silent', dropped: number }
}
