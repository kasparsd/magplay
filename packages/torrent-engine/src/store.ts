import { noopLogger } from '@magplay/observability'
import type { Logger } from '@magplay/observability'
// The torrent cache on disk: one folder per info hash with the data and a saved meta.torrent.
import fs from 'node:fs/promises'
import path from 'node:path'
import parseTorrent from 'parse-torrent'
import { badges, contentWarning, listFiles } from '@magplay/release-info'
import type { PlaybackEffort } from '@magplay/release-info'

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
  /** From the saved file list when it has no video, else from the title. */
  warning: string | null
}

/** What a search result would show for this torrent, judged from the title and the saved file list. */
function labels (name: string | null, files: Array<{ name: string, path: string, length: number }> | undefined): Pick<RecentTorrent, 'badges' | 'likelyDirect' | 'playbackEffort' | 'warning'> {
  const title = badges(name ?? '')
  const warning = files?.length ? contentWarning(listFiles({ name: name ?? '', files })) : null
  return warning ? { ...title, warning, likelyDirect: false, playbackEffort: null } : title
}

const INFO_HASH = /^[a-f0-9]{40}$/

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
    const [meta, stat] = await Promise.all([fs.readFile(path.join(folder, 'meta.torrent')).catch(() => null), fs.stat(folder).catch(() => null)])
    if (!meta || !stat) return null
    const parsed = await parseTorrent(meta).catch(() => null)
    return parsed && { infoHash: ih, name: parsed.name ?? null, length: parsed.length ?? null, lastUsed: Math.max(stat.mtimeMs, lastUsed(ih)), folder, ...labels(parsed.name ?? null, parsed.files) }
  }))
  const list = entries.filter(e => e !== null).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, limit)
  // How much is on the server; the folder holds the data and the metadata file
  return Promise.all(list.map(async ({ folder, ...e }) => {
    const bytes = await dirBytes(folder)
    return { ...e, onDisk: e.length === null ? bytes : Math.min(e.length, bytes) }
  }))
}

export interface EvictLimits {
  /** The most the cache may hold. */
  maxBytes: number
  /** Free space to leave on the cache's filesystem, whatever the cache holds. */
  minFreeBytes?: number
}

export interface EvictPolicy {
  /** Folders that are never deleted. */
  inUse: (name: string) => boolean
  /** Seeded folders go after every other folder, oldest first, and are unloaded before deletion. */
  seeded?: (name: string) => boolean
  unload?: (name: string) => Promise<void>
}

export interface Evicted {
  /** Folders deleted. */
  removed: number
  /** Bytes they took on disk. */
  bytes: number
  /** Folders left because they are in use. */
  kept: number
}

/** Bytes still to free on `dir`'s filesystem to leave `minFreeBytes`; 0 when it can't be measured. */
async function shortfall (dir: string, minFreeBytes: number): Promise<number> {
  if (minFreeBytes <= 0) return 0
  const stat = await fs.statfs(dir).catch(() => null)
  return stat ? Math.max(0, minFreeBytes - stat.bavail * stat.bsize) : 0
}

/**
 * Deletes least-recently-used folders until the cache fits in `maxBytes` and the filesystem has `minFreeBytes` free,
 * skipping those in use and taking seeded ones last. A `maxBytes` below 0 deletes every folder not in use.
 */
export async function evict (dir: string, { maxBytes, minFreeBytes = 0 }: EvictLimits, { inUse, seeded = () => false, unload }: EvictPolicy, logger: Logger = noopLogger): Promise<Evicted> {
  const names = await fs.readdir(dir).catch(() => [])
  const dirs = await Promise.all(names.map(async name => {
    const folder = path.join(dir, name)
    const stat = await fs.stat(folder).catch(() => null)
    return { name, folder, mtime: stat?.mtimeMs ?? 0, bytes: await dirBytes(folder), seeded: seeded(name) }
  }))
  let total = dirs.reduce((sum, d) => sum + d.bytes, 0)
  let short = await shortfall(dir, minFreeBytes)
  const out: Evicted = { removed: 0, bytes: 0, kept: 0 }
  for (const d of dirs.sort((a, b) => Number(a.seeded) - Number(b.seeded) || a.mtime - b.mtime)) {
    const overLimit = total > maxBytes
    if (!overLimit && short <= 0) break
    // An empty folder frees no space
    if (!overLimit && !d.bytes) continue
    if (inUse(d.name)) { out.kept++; continue }
    if (d.seeded) await unload?.(d.name)
    // A stream may have opened while the torrent was unloading
    if (inUse(d.name)) { out.kept++; continue }
    logger.info('cache.evicted', { torrentId: INFO_HASH.test(d.name) ? d.name : undefined, bytes: d.bytes, reason: maxBytes < 0 ? 'cleared' : overLimit ? 'limit' : 'free-space' })
    await fs.rm(d.folder, { recursive: true, force: true })
    total -= d.bytes
    short -= d.bytes
    out.removed++
    out.bytes += d.bytes
  }
  return out
}
