// The watch history this browser uses: the server's, shared with other devices, or its own in localStorage. The
// "Share watch history" setting picks one; they are never merged, and neither stands in for the other.
import { forgetPositions, listMembers, parseHistory, recentLists, removeTorrents, saveProgress } from '@magplay/api-contract'
import type { CachedTorrent, HistoryData, ProgressEntry, ProgressResponse, ProgressUpdate, RecentList, RecentResponse, Restore, UndoResponse } from '@magplay/api-contract'
import { api } from './api.ts'
import { getPreference, PREFERENCE } from './preferences.ts'
import { recall, remember } from './storage.ts'

/** Reverses one removal or forgetting. */
export type Undo = () => Promise<void>

export interface WatchHistory {
  /** The home page's lists. */
  lists: (signal?: AbortSignal) => Promise<RecentResponse>
  /** Saved entries of one torrent by file index. Rejects when they can't be asked for. */
  progress: (ih: string, signal?: AbortSignal) => Promise<Record<string, ProgressEntry>>
  /** Never rejects: a lost save must not interrupt playback. */
  save: (ih: string, idx: number, update: ProgressUpdate) => Promise<void>
  /** Forgets one file's position, a torrent's, or every position. */
  forget: (ih?: string, idx?: number) => Promise<Undo>
  /** Removes one torrent, or everything in one list, from the home page until it is used again. */
  remove: (which: { infoHash: string } | { list: RecentList }) => Promise<Undo>
}

async function clear (url: string): Promise<Undo> {
  const { undo } = await api<UndoResponse>(url, { method: 'DELETE' })
  return async () => { await api(`/api/undo/${undo}`, { method: 'POST' }) }
}
const withSignal = (signal?: AbortSignal): RequestInit => signal ? { signal } : {}

export const sharedHistory: WatchHistory = {
  lists: signal => api<RecentResponse>('/api/recent', withSignal(signal)),
  progress: async (ih, signal) => (await api<ProgressResponse>(`/api/progress/${ih}`, withSignal(signal))).files,
  // keepalive lets the save made while leaving the page finish
  save: async (ih, idx, update) => {
    await api(`/api/progress/${ih}/${idx}`, { method: 'PUT', json: update, keepalive: true }).catch(() => {})
  },
  forget: (ih, idx) => clear(['/api/progress', ih, idx].filter(part => part !== undefined).join('/')),
  remove: which => clear('list' in which ? `/api/recent?list=${which.list}` : `/api/recent/${which.infoHash}`),
}

/** Where a browser keeps its own history: localStorage's 'magplay:history'. */
export interface HistoryStorage {
  read: () => unknown
  write: (data: HistoryData) => void
}
const localStore: HistoryStorage = { read: () => recall('history'), write: data => { remember('history', data) } }

/** This browser's own history. The server is only asked which torrents it has cached. */
export function browserHistory (storage: HistoryStorage = localStore, cached = (signal?: AbortSignal) => api<CachedTorrent[]>('/api/cached', withSignal(signal))): WatchHistory {
  const read = (): HistoryData => parseHistory(storage.read()) ?? { torrents: {} }
  /** Read afresh and written at once, so tabs don't undo each other's changes. */
  function change<T> (apply: (data: HistoryData) => T): T {
    const data = read()
    const result = apply(data)
    storage.write(data)
    return result
  }
  const undo = (restore: Restore): Undo => () => Promise.resolve(change(restore))
  return {
    lists: async signal => {
      const torrents = await cached(signal)
      return recentLists(read(), torrents)
    },
    progress: ih => Promise.resolve(read().torrents[ih]?.files ?? {}),
    save: (ih, idx, update) => Promise.resolve(change(data => { saveProgress(data, ih, idx, update, Date.now()) })),
    forget: (ih, idx) => Promise.resolve(undo(change(data => forgetPositions(data, ih, idx)))),
    remove: async which => {
      const torrents = await cached()
      return undo(change(data => removeTorrents(data, 'list' in which ? listMembers(data, torrents, which.list) : torrents.filter(t => t.infoHash === which.infoHash))))
    },
  }
}

/** The history the setting picks now. A page keeps the one it asked for first; Settings asks again after a change. */
export const watchHistory = (): WatchHistory => getPreference(PREFERENCE.shareHistory) ? sharedHistory : browserHistory()
