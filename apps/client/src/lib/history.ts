// The current user's watch history, kept by the server.
import type { ProgressEntry, ProgressResponse, ProgressUpdate, RecentList, RecentResponse, UndoResponse } from '@magplay/api-contract'
import { api } from './api.ts'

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

export const watchHistory: WatchHistory = {
  lists: signal => api<RecentResponse>('/api/recent', withSignal(signal)),
  progress: async (ih, signal) => (await api<ProgressResponse>(`/api/progress/${ih}`, withSignal(signal))).files,
  // keepalive lets the save made while leaving the page finish
  save: async (ih, idx, update) => {
    await api(`/api/progress/${ih}/${idx}`, { method: 'PUT', json: update, keepalive: true }).catch(() => {})
  },
  forget: (ih, idx) => clear(['/api/progress', ih, idx].filter(part => part !== undefined).join('/')),
  remove: which => clear('list' in which ? `/api/recent?list=${which.list}` : `/api/recent/${which.infoHash}`),
}
