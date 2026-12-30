import { noopLogger } from '@magplay/observability'
import type { Logger } from '@magplay/observability'
// The torrent cache on disk: one folder per info hash with the data and a saved meta.torrent.
import fs from 'node:fs/promises'
import path from 'node:path'
import parseTorrent from 'parse-torrent'
import { badges, contentWarning, listFiles } from '@magplay/release-info'
import type { ListedFile, PlaybackEffort, TitleBadges } from '@magplay/release-info'

export interface RecentTorrent {
  infoHash: string
  name: string | null
  /** Bytes, from the metadata. */
  length: number | null
  /** ms; the folder's mtime or the last use since startup, whichever is later. */
  lastUsed: number
  /** Bytes on the server (torrent files are sparse). */
  onDisk: number
  /** The same title badges and playback estimate a search result shows. */
  badges: string[]
  likelyDirect: boolean
  playbackEffort: PlaybackEffort | null
  format: TitleBadges['format']
  /** From the saved file list when it has no video or audio, else from the title. */
  warning: string | null
  /** The video files in the saved metadata, in season and episode order, or its audio files when it has no video. */
  playable: Array<Pick<ListedFile, 'idx' | 'name' | 'season' | 'episode' | 'isAudio'>>
}

function playable (name: string, files: Array<{ name: string, path: string, length: number }> | undefined): RecentTorrent['playable'] {
  const listed = listFiles({ name, files: files ?? [] })
  // Beside video, audio files are extras
  const videos = listed.filter(f => f.isVideo)
  return (videos.length ? videos : listed.filter(f => f.isAudio)).map(({ idx, name, season, episode, isAudio }) => ({ idx, name, season, episode, isAudio }))
}

/** What a search result would show for this torrent, judged from the title and the saved file list. */
function labels (name: string | null, files: Array<{ name: string, path: string, length: number }> | undefined): Pick<RecentTorrent, 'badges' | 'likelyDirect' | 'playbackEffort' | 'format' | 'warning'> {
  const title = badges(name ?? '')
  const warning = files?.length ? contentWarning(listFiles({ name: name ?? '', files })) : null
  return warning ? { ...title, warning, likelyDirect: false, playbackEffort: null } : title
}

const INFO_HASH = /^[a-f0-9]{40}$/
/** The saved .torrent in a cache folder. Eviction keeps it. */
const META = 'meta.torrent'

/** Bytes the saved metadata takes on disk, or null when there is none. */
const metaBytes = (folder: string): Promise<number | null> => fs.stat(path.join(folder, META)).then(s => s.blocks * 512, () => null)

/** Bytes a folder takes on disk: `blocks` counts what's actually allocated. */
export async function dirBytes (dir: string): Promise<number> {
  let total = 0
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (entry.isFile()) total += await fs.stat(path.join(entry.parentPath, entry.name)).then(s => s.blocks * 512, () => 0)
  }
  return total
}

/** Torrents with metadata in the cache, most recently used first. */
export async function listCached (dir: string, limit: number, lastUsed: (infoHash: string) => number): Promise<RecentTorrent[]> {
  const names = (await fs.readdir(dir).catch(() => [])).filter(n => INFO_HASH.test(n))
  const entries = await Promise.all(names.map(async ih => {
    const folder = path.join(dir, ih)
    const [meta, stat] = await Promise.all([fs.readFile(path.join(folder, META)).catch(() => null), fs.stat(folder).catch(() => null)])
    if (!meta || !stat) return null
    const parsed = await parseTorrent(meta).catch(() => null)
    return parsed && { infoHash: ih, name: parsed.name ?? null, length: parsed.length ?? null, lastUsed: Math.max(stat.mtimeMs, lastUsed(ih)), folder, playable: playable(parsed.name ?? '', parsed.files), ...labels(parsed.name ?? null, parsed.files) }
  }))
  const list = entries.filter(e => e !== null).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, limit)
  // How much is on the server; the folder holds the data and the metadata file
  return Promise.all(list.map(async ({ folder, ...e }) => {
    const bytes = Math.max(0, await dirBytes(folder) - (await metaBytes(folder) ?? 0))
    return { ...e, onDisk: e.length === null ? bytes : Math.min(e.length, bytes) }
  }))
}

export interface EvictLimits {
  /** The most the cache may hold. */
  maxBytes: number
  /** Free space the cache's filesystem must keep, whatever the cache holds. */
  minFreeBytes?: number
}

export interface EvictPolicy {
  /** Folders that are never deleted. */
  inUse: (name: string) => boolean
  /** Seeded folders go after every other folder, oldest first, and are unloaded before deletion. */
  seeded?: (name: string) => boolean
  unload?: (name: string) => Promise<void>
  /** Told as a folder's data starts to go, so that nothing loads it before `done` settles. */
  deleting?: (name: string, done: Promise<void>) => void
  /** The newest folder alone is larger than the limit, and is being kept. */
  onOversized?: (name: string, bytes: number) => void
  /** Limits below this mean "keep next to nothing", so nothing is too large to delete. 1 GiB by default. */
  keepOversizedFrom?: number
}

export interface Evicted {
  /** Folders whose data was deleted. */
  removed: number
  /** Bytes that freed. */
  bytes: number
  /** Folders left because they are in use. */
  kept: number
  /** Folders that couldn't be deleted. */
  failed: number
}

/**
 * Bytes to free on `dir`'s filesystem. Below the minimum plus some headroom, eviction restores that headroom: stopping
 * at the minimum itself would leave downloads and conversions to cross it before the next check. The headroom is
 * 1 GiB, or a tenth of a small disk. 0 when the disk is fine or can't be measured.
 */
export async function shortfall (dir: string, minFreeBytes: number): Promise<number> {
  if (minFreeBytes <= 0) return 0
  const stat = await fs.statfs(dir).catch(() => null)
  if (!stat) return 0
  const target = minFreeBytes + freeHeadroom(stat.blocks * stat.bsize)
  return Math.max(0, target - stat.bavail * stat.bsize)
}

/** The free space eviction keeps above the minimum on a disk of `diskBytes`. */
export const freeHeadroom = (diskBytes: number): number => Math.min(1024 ** 3, diskBytes / 10)

/** Deletes a folder's data and leaves its saved metadata, so the torrent stays listed and reopens without peers sending it. */
async function removeData (folder: string, hasMeta: boolean, mtime: number): Promise<void> {
  if (!hasMeta) return fs.rm(folder, { recursive: true, force: true })
  for (const entry of await fs.readdir(folder)) {
    if (entry !== META) await fs.rm(path.join(folder, entry), { recursive: true, force: true })
  }
  // Deleting isn't use: keep the folder's place in the list and in the eviction order
  await fs.utimes(folder, new Date(mtime), new Date(mtime))
}

/**
 * Deletes the data of least-recently-used folders until the cache fits in `maxBytes` and the filesystem has its minimum
 * free, skipping folders in use and taking seeded ones last. A `maxBytes` below 0 deletes the data of every folder not in
 * use. A folder that can't be deleted is logged and passed over.
 */
export async function evict (dir: string, { maxBytes, minFreeBytes = 0 }: EvictLimits, { inUse, seeded = () => false, unload, deleting, onOversized, keepOversizedFrom = 1024 ** 3 }: EvictPolicy, logger: Logger = noopLogger): Promise<Evicted> {
  const names = await fs.readdir(dir).catch(() => [])
  const dirs = await Promise.all(names.map(async name => {
    const folder = path.join(dir, name)
    const stat = await fs.stat(folder).catch(() => null)
    const [bytes, meta] = await Promise.all([dirBytes(folder), metaBytes(folder)])
    return { name, folder, mtime: stat?.mtimeMs ?? 0, bytes, data: Math.max(0, bytes - (meta ?? 0)), hasMeta: meta !== null, seeded: seeded(name) }
  }))
  // A torrent too large for the limit would be deleted as soon as it was idle. While it is the newest it is kept and not
  // counted, so the others still have the whole limit; free space is still enforced.
  const newest = dirs.filter(d => d.data).sort((a, b) => b.mtime - a.mtime)[0]
  const oversized = maxBytes >= keepOversizedFrom && newest && newest.data > maxBytes ? newest : undefined
  if (oversized) onOversized?.(oversized.name, oversized.data)
  let total = dirs.reduce((sum, d) => sum + d.bytes, 0) - (oversized?.bytes ?? 0)
  let short = await shortfall(dir, minFreeBytes)
  const out: Evicted = { removed: 0, bytes: 0, kept: 0, failed: 0 }
  for (const d of dirs.sort((a, b) => Number(a.seeded) - Number(b.seeded) || a.mtime - b.mtime)) {
    const overLimit = total > maxBytes
    if (!overLimit && short <= 0) break
    if (d === oversized && short <= 0) continue
    // Nothing to free: only saved metadata, or an empty folder when it is space that is short
    if (!d.data && (d.hasMeta || !overLimit)) continue
    if (inUse(d.name)) { out.kept++; continue }
    const torrentId = INFO_HASH.test(d.name) ? d.name : undefined
    try {
      if (d.seeded) await unload?.(d.name)
      // It may have been used while it was unloading
      if (inUse(d.name)) { out.kept++; continue }
      const done = removeData(d.folder, d.hasMeta, d.mtime)
      deleting?.(d.name, done)
      await done
    } catch (err) {
      logger.error('cache.eviction.failed', { torrentId, err })
      out.failed++
      continue
    }
    logger.info('cache.evicted', { torrentId, bytes: d.data, reason: maxBytes < 0 ? 'cleared' : overLimit ? 'limit' : 'free-space' })
    if (d !== oversized) total -= d.data
    short -= d.data
    out.removed++
    out.bytes += d.data
  }
  return out
}
