// The shared watch history: what every device that shares it has watched and removed from its home page.
// The rules are api-contract's; this holds the data in memory and keeps it in one JSON file next to the settings.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { noopLogger } from '@magplay/observability'
import type { Logger } from '@magplay/observability'
import { forgetPositions, listMembers, parseHistory, recentLists, removeTorrents, saveProgress } from '@magplay/api-contract'
import type { CachedTorrent, HistoryData, ProgressEntry, ProgressUpdate, RecentList, RecentResponse, Restore } from '@magplay/api-contract'
import { writeJsonFile } from '../json-file.ts'

/** Positions arrive every few seconds during playback; writing them less often spares a small host's flash storage. */
const WRITE_EVERY_MS = 10_000
/** Removals and forgettings that can still be undone. */
const MAX_UNDOS = 20

export interface History {
  progress: (ih: string) => Record<string, ProgressEntry>
  save: (ih: string, idx: number, update: ProgressUpdate) => void
  lists: (cached: readonly CachedTorrent[]) => RecentResponse
  /** Forgets one file's position, one torrent's, or (with no arguments) every position. Returns an undo id. */
  forget: (ih?: string, idx?: number) => string
  /** Removes one cached torrent, or every torrent of one list, from the home page. Returns an undo id. */
  remove: (cached: readonly CachedTorrent[], which: { infoHash: string } | { list: RecentList }) => string
  /** Reverses a forget() or remove(). False when the id is no longer known. */
  undo: (id: string) => boolean
  /** Writes anything still waiting. */
  close: () => void
}

function read (file: string, logger: Logger): HistoryData {
  try {
    const data = parseHistory(JSON.parse(fs.readFileSync(file, 'utf8')))
    if (data) return data
    logger.warn('history.file.invalid', {}, 'Watch history is not in the expected form; starting empty')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn('history.file.invalid', { err }, 'Watch history could not be read; starting empty')
  }
  return { torrents: {} }
}

export function createHistory ({ file, logger = noopLogger, writeEveryMs = WRITE_EVERY_MS }: { file: string, logger?: Logger, writeEveryMs?: number }): History {
  const data = read(file, logger)
  const undos = new Map<string, Restore>()
  let timer: NodeJS.Timeout | undefined
  let dirty = false

  function write (): void {
    clearTimeout(timer)
    timer = undefined
    if (!dirty) return
    try {
      writeJsonFile(file, data)
      dirty = false
    } catch (err) {
      logger.error('history.save.failed', { err }) // kept in memory; the next change tries again
    }
  }
  /** What the viewer cleared or brought back doesn't wait. */
  const now = (): void => {
    dirty = true
    write()
  }
  const undoable = (restore: Restore): string => {
    const id = randomUUID()
    undos.set(id, restore)
    if (undos.size > MAX_UNDOS) undos.delete(undos.keys().next().value!)
    now()
    return id
  }

  return {
    progress: ih => ({ ...data.torrents[ih]?.files }),
    save (ih, idx, update) {
      saveProgress(data, ih, idx, update, Date.now())
      dirty = true
      timer ??= setTimeout(write, writeEveryMs).unref()
    },
    lists: cached => recentLists(data, cached),
    forget: (ih, idx) => undoable(forgetPositions(data, ih, idx)),
    remove: (cached, which) => undoable(removeTorrents(data, 'list' in which ? listMembers(data, cached, which.list) : cached.filter(t => t.infoHash === which.infoHash))),
    undo (id) {
      const restore = undos.get(id)
      if (!restore) return false
      undos.delete(id)
      restore(data)
      now()
      return true
    },
    close: write,
  }
}
