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

/** A cached torrent and its videos in season and episode order. */
export type CachedTorrent = RecentTorrent & { videos: FileRef[] }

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
}

/** A file named in a home page row. */
export interface FileRef {
  idx: number
  /** Path in the torrent. */
  name: string
  season: number | null
  episode: number | null
}

/** What a Continue watching row plays. */
export interface UpNext extends FileRef {
  /** Where it resumes, in seconds; 0 for an episode not started. */
  position: number
  duration: number | null
  /** The finished episode this one follows, or null when this file was left unfinished. */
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

/**
 * Return a useful absolute resume timestamp, or 0 for restart/no history.
 * `record` may come from a file or another server version, so it is checked rather than trusted.
 */
export function resumePosition (record: unknown, duration?: unknown): number {
  if (!record || typeof record !== 'object') return 0
  const { position, completed, duration: saved } = record as Partial<Record<keyof ProgressEntry, unknown>>
  if (completed === true || typeof position !== 'number' || !Number.isFinite(position) || position < 5) return 0
  if (nearEnd(position, knownDuration(duration) ?? knownDuration(saved))) return 0
  return position
}

export interface Continuation<F> {
  file: F
  position: number
  duration: number | null
  /** The finished episode `file` follows, or null when `file` itself was left unfinished. */
  after: F | null
  at: number
}

/**
 * What to carry on with in a torrent: the video played last when it was left unfinished; after a finished episode, the
 * next one; otherwise nothing. `videos` are in season and episode order, as a torrent's file list is.
 */
export function continueWith<F extends { idx: number, episode: number | null }> (videos: readonly F[], progress: Readonly<Record<string, ProgressEntry>>): Continuation<F> | null {
  let last = -1
  videos.forEach((f, i) => { if (progress[f.idx] && (last < 0 || progress[f.idx]!.at > progress[videos[last]!.idx]!.at)) last = i })
  const file = videos[last]
  if (!file) return null
  const entry = progress[file.idx]!
  const at = entry.at
  const position = resumePosition(entry)
  if (position) return { file, position, duration: entry.duration, after: null, at }
  if (file.episode === null) return null
  if (entry.completed) {
    const next = videos[last + 1]
    if (!next || next.episode === null) return null
    return { file: next, position: resumePosition(progress[next.idx]), duration: progress[next.idx]?.duration ?? null, after: file, at }
  }
  // Barely started, straight after the previous episode: still the one to carry on with
  const previous = videos[last - 1]
  return previous && previous.episode !== null && progress[previous.idx]?.completed ? { file, position: 0, duration: entry.duration, after: previous, at } : null
}

// The home page's lists, from one user's history.

/** Rows in each home page list. */
const LISTED = 20

const ref = ({ idx, name, season, episode }: FileRef): FileRef => ({ idx, name, season, episode })

/** The cached torrents on the home page, each with what it would carry on with and what was played last. */
function listed (data: HistoryData, cached: readonly CachedTorrent[]) {
  return cached.flatMap(({ videos, ...torrent }) => {
    const history = data.torrents[torrent.infoHash]
    // Compared with the torrent's own last use, so no two clocks are involved
    if (history?.removed !== undefined && torrent.lastUsed <= history.removed) return []
    const files = history?.files ?? {}
    const [last] = videos.filter(f => files[f.idx]).sort((a, b) => files[b.idx]!.at - files[a.idx]!.at)
    const found = continueWith(videos, files)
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
