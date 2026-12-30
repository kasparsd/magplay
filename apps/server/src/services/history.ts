// What each user has watched: positions, a log of plays, marks, and what they removed from their home page. The rules
// for the home page lists are api-contract's.
import { randomUUID } from 'node:crypto'
import { listMembers, recentLists } from '@magplay/api-contract'
import type { CachedTorrent, HistoryData, ProgressEntry, ProgressUpdate, RecentList, RecentResponse } from '@magplay/api-contract'
import { transaction } from '../db.ts'
import type { Database } from '../db.ts'
import { fileWork } from './works.ts'
import type { Release, Work } from './works.ts'

/** Removals and forgettings that can still be undone, per user. */
const MAX_UNDOS = 20
/** Coming back to a file within this is the same viewing. */
const SAME_PLAY_MS = 30 * 60_000
const MAX_RELEASES = 50
/** The work of a file that is no film or episode, such as a soundtrack's track. Real keys start with "name:". */
const NO_WORK = 'none'

export interface Tracks { audioTrack?: number | null | undefined, subtitleTrack?: number | null | undefined }
export interface FileSeen { infoHash: string, idx: number, name: string, torrentName: string, season: number | null, episode: number | null }
export interface WorkMarks { favorite: boolean, liked: boolean | null, rating: number | null, hidden: boolean }
/** What a user has done with a film or episode, over all its releases. */
export interface WorkState extends WorkMarks {
  watched: boolean
  playCount: number
  lastPlayed: number | null
  /** Where the file played last was left; 0 once watched. */
  position: number
  duration: number | null
}

type Row = Record<string, string | number | null>

export interface History {
  progress: (userId: string, ih: string) => Record<string, ProgressEntry>
  save: (userId: string, ih: string, idx: number, update: ProgressUpdate, tracks?: Tracks) => void
  lists: (userId: string, cached: readonly CachedTorrent[]) => RecentResponse
  /** Forgets one file, one torrent, or (with neither) everything watched. Returns an undo id. */
  forget: (userId: string, ih?: string, idx?: number) => string
  /** Removes one cached torrent, or every torrent of one list, from the home page. Returns an undo id. */
  remove: (userId: string, cached: readonly CachedTorrent[], which: { infoHash: string } | { list: RecentList }) => string
  /** Reverses a forget() or remove(). False when the id is no longer known. */
  undo: (userId: string, id: string) => boolean
  /** Whether it is known which film or episode a file is, or that it is none. */
  knows: (ih: string, idx: number) => boolean
  see: (file: FileSeen) => void
  /** Marks a file as no film or episode, so that playing it says nothing about its torrent's film. */
  seeOther: (ih: string, idx: number) => void
  /** Remembers a film or episode and where to get it, so it can be shown again after the cache is cleared. */
  keep: (work: Work) => void
  work: (key: string) => Work | null
  /** With `file`, what was done with that file alone, and the marks set on `key`. */
  state: (userId: string, key: string, releases?: readonly Release[], file?: { ih: string, idx: number }) => WorkState
  /** Files that are no film, at least `minSeconds` long and left part-way, the latest first. */
  unfinished: (userId: string, minSeconds: number) => Array<{ ih: string, idx: number }>
  mark: (userId: string, key: string, marks: Partial<WorkMarks> & { watched?: boolean }) => void
  /** Works left part-way, the latest first. */
  resume: (userId: string) => Work[]
  favorites: (userId: string) => Work[]
}

export function createHistory ({ db }: { db: Database }): History {
  const undos = new Map<string, Map<string, () => void>>()
  const undoable = (userId: string, restore: () => void): string => {
    const id = randomUUID()
    const own = undos.get(userId) ?? new Map<string, () => void>()
    undos.set(userId, own.set(id, restore))
    if (own.size > MAX_UNDOS) own.delete(own.keys().next().value!)
    return id
  }
  const all = (sql: string, ...args: Array<string | number>): Row[] => db.prepare(sql).all(...args) as Row[]
  const restoreRows = (table: string, rows: Row[]): void => {
    for (const row of rows) {
      const keys = Object.keys(row)
      // Anything saved since stays
      db.prepare(`INSERT OR IGNORE INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map(k => row[k]!))
    }
  }

  const entry = (row: Row): ProgressEntry => ({ position: Number(row.position), duration: row.duration === null ? null : Number(row.duration), completed: row.completed === 1, at: Number(row.played_at) })

  /** One user's history in the shape the list rules read. */
  function data (userId: string): HistoryData {
    const torrents: HistoryData['torrents'] = {}
    const of = (ih: string) => (torrents[ih] ??= { files: {} })
    for (const row of all('SELECT * FROM user_files WHERE user_id = ?', userId)) of(String(row.info_hash)).files[String(row.file_index)] = entry(row)
    for (const row of all('SELECT * FROM user_torrents WHERE user_id = ?', userId)) of(String(row.info_hash)).removed = Number(row.removed_at)
    return { torrents }
  }

  function work (key: string): Work | null {
    const row = db.prepare('SELECT work, name, year, releases FROM works WHERE work = ?').get(key) as { work: string, name: string, year: number | null, releases: string } | undefined
    return row ? { work: row.work, name: row.name, year: row.year, releases: JSON.parse(row.releases) as Release[] } : null
  }
  function keep (item: Work): void {
    const releases = [...new Map([...work(item.work)?.releases ?? [], ...item.releases].map(r => [r.id, r])).values()].slice(-MAX_RELEASES)
    db.prepare('INSERT INTO works (work, name, year, releases) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET releases = excluded.releases')
      .run(item.work, item.name, item.year, JSON.stringify(releases))
  }
  const works = (keys: Row[]): Work[] => keys.flatMap(row => work(String(row.work)) ?? [])

  return {
    keep,
    work,
    knows: (ih, idx) => !!db.prepare('SELECT 1 FROM files WHERE info_hash = ? AND file_index = ?').get(ih, idx),
    see ({ infoHash, idx, name, torrentName, season, episode }) {
      const { work: key, name: title, year } = fileWork(torrentName, season, episode)
      transaction(db, () => {
        db.prepare('INSERT OR IGNORE INTO files (info_hash, file_index, name, torrent_name, work) VALUES (?, ?, ?, ?, ?)').run(infoHash, idx, name, torrentName, key)
        keep({ work: key, name: title, year, releases: [{ id: infoHash, label: torrentName, size: null, infoHash, magnet: null, linkId: null }] })
      })
    },

    seeOther (ih, idx) {
      db.prepare("INSERT OR IGNORE INTO files (info_hash, file_index, name, work) VALUES (?, ?, '', ?)").run(ih, idx, NO_WORK)
    },

    progress (userId, ih) {
      const files = Object.fromEntries(all('SELECT * FROM user_files WHERE user_id = ? AND info_hash = ?', userId, ih).map(row => [String(row.file_index), entry(row)]))
      // A mark set by hand since the file was last played wins
      for (const row of all('SELECT f.file_index, w.watched, w.marked_at FROM files f JOIN user_works w ON w.work = f.work AND w.user_id = ? WHERE f.info_hash = ? AND w.marked_at IS NOT NULL', userId, ih)) {
        const idx = String(row.file_index)
        const found = files[idx]
        if (found && found.at > Number(row.marked_at)) continue
        files[idx] = { position: 0, duration: found?.duration ?? null, completed: row.watched === 1, at: Number(row.marked_at) }
      }
      return files
    },

    save (userId, ih, idx, { position, duration, completed }, { audioTrack = null, subtitleTrack = null } = {}) {
      const now = Date.now()
      transaction(db, () => {
        db.prepare(`INSERT INTO user_files (user_id, info_hash, file_index, position, duration, completed, played_at, audio_track, subtitle_track)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET position = excluded.position, duration = excluded.duration,
          completed = excluded.completed, played_at = excluded.played_at, audio_track = COALESCE(excluded.audio_track, audio_track),
          subtitle_track = COALESCE(excluded.subtitle_track, subtitle_track)`)
          .run(userId, ih, idx, position, duration, completed ? 1 : 0, now, audioTrack, subtitleTrack)
        const last = db.prepare('SELECT id, completed, ended_at FROM plays WHERE user_id = ? AND info_hash = ? AND file_index = ? ORDER BY ended_at DESC, id DESC LIMIT 1').get(userId, ih, idx) as { id: number, completed: number, ended_at: number } | undefined
        // Starting over after the end is another viewing
        if (last && now - last.ended_at <= SAME_PLAY_MS && !(last.completed && !completed)) {
          db.prepare('UPDATE plays SET ended_at = ?, position = ?, completed = ? WHERE id = ?').run(now, position, completed ? 1 : 0, last.id)
        } else {
          db.prepare('INSERT INTO plays (user_id, info_hash, file_index, started_at, ended_at, position, completed) VALUES (?, ?, ?, ?, ?, ?, ?)').run(userId, ih, idx, now, now, position, completed ? 1 : 0)
        }
      })
    },

    lists: (userId, cached) => recentLists(data(userId), cached),

    forget (userId, ih, idx) {
      const scope = ih === undefined ? { sql: '', args: [] } : idx === undefined ? { sql: ' AND info_hash = ?', args: [ih] } : { sql: ' AND info_hash = ? AND file_index = ?', args: [ih, idx] }
      const positions = all(`SELECT * FROM user_files WHERE user_id = ?${scope.sql}`, userId, ...scope.args)
      const plays = all(`SELECT * FROM plays WHERE user_id = ?${scope.sql}`, userId, ...scope.args)
      const marked = `user_id = ? AND marked_at IS NOT NULL${ih === undefined ? '' : ` AND work IN (SELECT work FROM files WHERE 1${scope.sql})`}`
      const marks = all(`SELECT work, watched, marked_at FROM user_works WHERE ${marked}`, userId, ...scope.args)
      transaction(db, () => {
        db.prepare(`DELETE FROM user_files WHERE user_id = ?${scope.sql}`).run(userId, ...scope.args)
        db.prepare(`DELETE FROM plays WHERE user_id = ?${scope.sql}`).run(userId, ...scope.args)
        db.prepare(`UPDATE user_works SET watched = NULL, marked_at = NULL WHERE ${marked}`).run(userId, ...scope.args)
      })
      return undoable(userId, () => {
        transaction(db, () => {
          restoreRows('user_files', positions)
          restoreRows('plays', plays)
          for (const m of marks) db.prepare('UPDATE user_works SET watched = ?, marked_at = ? WHERE user_id = ? AND work = ? AND marked_at IS NULL').run(m.watched!, m.marked_at!, userId, m.work!)
        })
      })
    },

    remove (userId, cached, which) {
      const torrents = 'list' in which ? listMembers(data(userId), cached, which.list) : cached.filter(t => t.infoHash === which.infoHash)
      const before = torrents.map(({ infoHash, lastUsed }) => {
        const previous = db.prepare('SELECT removed_at FROM user_torrents WHERE user_id = ? AND info_hash = ?').get(userId, infoHash) as { removed_at: number } | undefined
        return { infoHash, lastUsed, previous: previous?.removed_at }
      })
      transaction(db, () => {
        const set = db.prepare('INSERT INTO user_torrents (user_id, info_hash, removed_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET removed_at = excluded.removed_at')
        for (const t of before) set.run(userId, t.infoHash, t.lastUsed)
      })
      return undoable(userId, () => {
        transaction(db, () => {
          for (const { infoHash, lastUsed, previous } of before) {
            // Only what this removal still holds
            if (previous === undefined) db.prepare('DELETE FROM user_torrents WHERE user_id = ? AND info_hash = ? AND removed_at = ?').run(userId, infoHash, lastUsed)
            else db.prepare('UPDATE user_torrents SET removed_at = ? WHERE user_id = ? AND info_hash = ? AND removed_at = ?').run(previous, userId, infoHash, lastUsed)
          }
        })
      })
    },

    undo (userId, id) {
      const restore = undos.get(userId)?.get(id)
      if (!restore) return false
      undos.get(userId)!.delete(id)
      restore()
      return true
    },

    state (userId, key, releases = [], file) {
      const hashes = releases.flatMap(r => r.infoHash ?? [])
      // The work's own files, and whatever was played from the releases on offer
      const match = file
        ? 'info_hash = ? AND file_index = ?'
        : `(info_hash, file_index) IN (SELECT info_hash, file_index FROM files WHERE work = ?)${hashes.length ? ` OR (info_hash IN (${hashes.map(() => '?').join(', ')}) AND (info_hash, file_index) NOT IN (SELECT info_hash, file_index FROM files WHERE work = '${NO_WORK}'))` : ''}`
      const args = file ? [file.ih, file.idx] : [key, ...hashes]
      const [last] = all(`SELECT * FROM user_files WHERE user_id = ? AND (${match}) ORDER BY played_at DESC LIMIT 1`, userId, ...args)
      const [plays] = all(`SELECT COUNT(*) AS count, MAX(ended_at) AS completed_at FROM plays WHERE user_id = ? AND completed = 1 AND (${match})`, userId, ...args)
      const [mine] = all('SELECT * FROM user_works WHERE user_id = ? AND work = ?', userId, key)
      const playCount = Number(plays!.count)
      const completedAt = Number(plays!.completed_at ?? 0)
      // The later of a completed play and a mark set by hand
      const watched = mine?.marked_at != null && Number(mine.marked_at) >= completedAt ? mine.watched === 1 : playCount > 0
      const current = last && !(mine?.marked_at != null && Number(mine.marked_at) > Number(last.played_at)) && last.completed !== 1 ? entry(last) : null
      return {
        watched,
        playCount,
        lastPlayed: last ? Number(last.played_at) : null,
        position: current?.position ?? 0,
        duration: last?.duration == null ? null : Number(last.duration),
        favorite: mine?.favorite_at != null,
        liked: mine?.liked == null ? null : mine.liked === 1,
        rating: mine?.rating == null ? null : Number(mine.rating),
        hidden: mine?.hidden_at != null,
      }
    },

    mark (userId, key, { favorite, liked, rating, hidden, watched }) {
      const now = Date.now()
      const columns: Record<string, number | null> = {
        ...(favorite !== undefined && { favorite_at: favorite ? now : null }),
        ...(liked !== undefined && { liked: liked === null ? null : liked ? 1 : 0 }),
        ...(rating !== undefined && { rating }),
        ...(hidden !== undefined && { hidden_at: hidden ? now : null }),
        ...(watched !== undefined && { watched: watched ? 1 : 0, marked_at: now }),
      }
      const keys = Object.keys(columns)
      if (!keys.length) return
      // Only the columns this action changes, so a progress report can't undo a favorite
      db.prepare(`INSERT INTO user_works (user_id, work, ${keys.join(', ')}) VALUES (?, ?, ${keys.map(() => '?').join(', ')}) ON CONFLICT DO UPDATE SET ${keys.map(k => `${k} = excluded.${k}`).join(', ')}`)
        .run(userId, key, ...keys.map(k => columns[k]!))
    },

    resume: userId => works(all(`SELECT f.work, MAX(u.played_at) AS at FROM user_files u JOIN files f USING (info_hash, file_index)
      WHERE u.user_id = ? AND f.work != '${NO_WORK}' AND u.completed = 0 AND u.position >= 5 GROUP BY f.work ORDER BY at DESC LIMIT 20`, userId)),
    unfinished: (userId, minSeconds) => all(`SELECT u.info_hash, u.file_index FROM user_files u JOIN files f USING (info_hash, file_index)
      WHERE u.user_id = ? AND f.work = '${NO_WORK}' AND u.completed = 0 AND u.position >= 5 AND u.duration >= ? ORDER BY u.played_at DESC LIMIT 20`, userId, minSeconds)
      .map(row => ({ ih: String(row.info_hash), idx: Number(row.file_index) })),
    favorites: userId => works(all('SELECT work FROM user_works WHERE user_id = ? AND favorite_at IS NOT NULL ORDER BY favorite_at DESC LIMIT 200', userId)),
  }
}
