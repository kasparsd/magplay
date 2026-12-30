// Playback positions and the home page lists. The Player writes entries, the server keeps them for each user, and both
// read them with the same resume rules.
import type { RecentTorrent } from './search.ts'

export interface ProgressEntry {
  /** Seconds from the start of the file */
  position: number
  duration: number | null
  completed: boolean
  /** When it was saved, ms since the epoch, by the server's clock. */
  at: number
}

/** One torrent's watch history. */
export interface TorrentHistory {
  /** The torrent's last use when it was removed from the home page; a later use lists it again. */
  removed?: number
  /** Saved entries by torrent file index. */
  files: Record<string, ProgressEntry>
}

/** A user's watch history, as the list rules read it. */
export interface HistoryData {
  torrents: Record<string, TorrentHistory>
}

/** A cached torrent and its videos in season and episode order, or its audio files by path when it has no video. */
export type CachedTorrent = RecentTorrent & { playable: FileRef[] }

/** PUT /api/progress/:ih/:idx */
export type ProgressUpdate = Omit<ProgressEntry, 'at'>

/** GET /api/progress/:ih: saved entries by torrent file index; empty when there are none. */
export interface ProgressResponse {
  files: Record<string, ProgressEntry>
}

/** The file of a torrent that was played last. */
export interface PlayedFile extends ProgressEntry {
  idx: number
  /** Path in the torrent. */
  name: string
  season: number | null
  episode: number | null
  isAudio: boolean
}

/** A file named in a home page row. */
export interface FileRef {
  idx: number
  /** Path in the torrent. */
  name: string
  season: number | null
  episode: number | null
  isAudio: boolean
}

/** What a Continue watching row plays. */
export interface UpNext extends FileRef {
  /** Where it resumes, in seconds; 0 for an episode or track not started, or a short track. */
  position: number
  duration: number | null
  /** The finished episode or track this one follows, or null when this file was left unfinished. */
  after: FileRef | null
  /** When the torrent was last played, ms since the epoch. */
  at: number
}

/**
 * GET /api/recent: the home page's two lists, each newest first. A torrent is in one of them at most, and in neither
 * once removed, until it is used again.
 */
export interface RecentResponse {
  continueWatching: Array<RecentTorrent & { next: UpNext }>
  /** Other cached torrents. */
  recent: Array<RecentTorrent & { played: PlayedFile | null }>
}

export type RecentList = 'continue' | 'recent'

/** The answer to a removal or forgetting: POST /api/undo/:id reverses it. */
export interface UndoResponse {
  undo: string
}

const knownDuration = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
const nearEnd = (position: number, duration: number | null): boolean => duration !== null && duration - position <= Math.min(30, duration * 0.05)

/** Create a per-file record; null means the input is not safe to save. */
export function progressEntry (position: number, duration: unknown, { ended = false } = {}): ProgressUpdate | null {
  if (!Number.isFinite(position) || position < 0) return null
  const known = knownDuration(duration)
  if (known !== null) position = Math.min(position, known)
  return { position, duration: known, completed: ended || nearEnd(position, known) }
}

/** Audio shorter than this, such as a song, starts from the beginning. */
export const RESUME_AUDIO_S = 600

/**
 * Return a useful absolute resume timestamp, or 0 for restart/no history.
 * `record` may come from a file or another server version, so it is checked rather than trusted.
 */
export function resumePosition (record: unknown, duration?: unknown, { audio = false } = {}): number {
  if (!record || typeof record !== 'object') return 0
  const { position, completed, duration: saved } = record as Partial<Record<keyof ProgressEntry, unknown>>
  if (completed === true || typeof position !== 'number' || !Number.isFinite(position) || position < 5) return 0
  const known = knownDuration(duration) ?? knownDuration(saved)
  if (nearEnd(position, known) || (audio && (known === null || known < RESUME_AUDIO_S))) return 0
  return position
}

export interface Continuation<F> {
  file: F
  position: number
  duration: number | null
  /** The finished episode or track `file` follows, or null when `file` itself was left unfinished. */
  after: F | null
  at: number
}

/**
 * What to carry on with in a torrent: the file played last when it was left unfinished; after a finished episode or
 * audio track, the next one; otherwise nothing. `files` are in the order a torrent's file list has them.
 */
export function continueWith<F extends { idx: number, episode: number | null, isAudio?: boolean }> (files: readonly F[], progress: Readonly<Record<string, ProgressEntry>>): Continuation<F> | null {
  let last = -1
  files.forEach((f, i) => { if (progress[f.idx] && (last < 0 || progress[f.idx]!.at > progress[files[last]!.idx]!.at)) last = i })
  const file = files[last]
  if (!file) return null
  const entry = progress[file.idx]!
  const at = entry.at
  const audio = !!file.isAudio
  const position = resumePosition(entry, undefined, { audio })
  if (position) return { file, position, duration: entry.duration, after: null, at }
  // Tracks run in sequence like episodes, though they carry no episode number
  if (!audio && file.episode === null) return null
  if (entry.completed) {
    const next = files[last + 1]
    if (!next || (audio ? !next.isAudio : next.episode === null)) return null
    return { file: next, position: resumePosition(progress[next.idx], undefined, { audio }), duration: progress[next.idx]?.duration ?? null, after: file, at }
  }
  // Which track was playing matters even where its position doesn't
  if (audio) return { file, position: 0, duration: entry.duration, after: null, at }
  // Barely started, straight after the previous episode: still the one to carry on with
  const previous = files[last - 1]
  return previous && previous.episode !== null && progress[previous.idx]?.completed ? { file, position: 0, duration: entry.duration, after: previous, at } : null
}

// The home page's lists, from one user's history.

/** Rows in each home page list. */
const LISTED = 20

const ref = ({ idx, name, season, episode, isAudio }: FileRef): FileRef => ({ idx, name, season, episode, isAudio })

/** The cached torrents on the home page, each with what it would carry on with and what was played last. */
function listed (data: HistoryData, cached: readonly CachedTorrent[]) {
  return cached.flatMap(({ playable, ...torrent }) => {
    const history = data.torrents[torrent.infoHash]
    // Compared with the torrent's own last use, so no two clocks are involved
    if (history?.removed !== undefined && torrent.lastUsed <= history.removed) return []
    const files = history?.files ?? {}
    const [last] = playable.filter(f => files[f.idx]).sort((a, b) => files[b.idx]!.at - files[a.idx]!.at)
    const found = continueWith(playable, files)
    const next: UpNext | null = found && { ...ref(found.file), position: found.position, duration: found.duration, at: found.at, after: found.after && ref(found.after) }
    return [{ torrent, next, played: last ? { ...ref(last), ...files[last.idx]! } : null }]
  })
}

/** The home page's lists. `cached` is most recently used first. */
export function recentLists (data: HistoryData, cached: readonly CachedTorrent[]): RecentResponse {
  const all = listed(data, cached)
  return {
    continueWatching: all.flatMap(({ torrent, next }) => next ? [{ ...torrent, next }] : []).sort((a, b) => b.next.at - a.next.at).slice(0, LISTED),
    recent: all.flatMap(({ torrent, next, played }) => next ? [] : [{ ...torrent, played }]).slice(0, LISTED),
  }
}

/** Everything in one home page list, rows past its limit included. */
export const listMembers = (data: HistoryData, cached: readonly CachedTorrent[], list: RecentList): CachedTorrent[] => {
  const ids = new Set(listed(data, cached).filter(t => (t.next !== null) === (list === 'continue')).map(t => t.torrent.infoHash))
  return cached.filter(t => ids.has(t.infoHash))
}
