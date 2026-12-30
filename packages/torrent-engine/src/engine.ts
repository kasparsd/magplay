import { randomUUID } from 'node:crypto'
import { noopLogger, noopMetrics, observeJob, outcome } from '@magplay/observability'
import type { Logger, Metrics, OperationContext } from '@magplay/observability'
// The torrent engine: one WebTorrent client, a metadata store and cache on disk, deadlines for loading,
// idle unloading and size-based eviction. Created by createTorrentEngine() and released by close().
import fs from 'node:fs/promises'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import type { Torrent as WtTorrent, TorrentFile as WtFile } from 'webtorrent'
import parseTorrent from 'parse-torrent'
import type { ParsedTorrent } from 'parse-torrent'
import { contentWarning, listFiles } from '@magplay/release-info'
import type { ListedFile, TorrentLike } from '@magplay/release-info'
import { EngineBusyError, InvalidTorrentError, NoSuchFileError, TorrentFailedError } from './errors.ts'
import { createLimiter } from './limits.ts'
import { waitForTorrent } from './ready.ts'
import { announceList } from './trackers.ts'
import { activity } from './activity.ts'
import { readWait } from './waits.ts'
import type { Reader, ReadWait } from './waits.ts'
import type { TorrentActivity } from './activity.ts'
import { dirBytes, evict, listCached, shortfall } from './store.ts'
import type { EvictLimits, Evicted, EvictPolicy, RecentTorrent } from './store.ts'

/** Settings read on each use, so a saved change applies without a restart. */
export interface LiveOptions {
  /** Torrents loading (waiting for metadata or checking) at once; more fail fast with EngineBusyError. */
  maxLoads: number
  /** Added to every torrent's announce list. */
  extraTrackers: readonly string[]
  metadataTimeoutMs: number
  checkingTimeoutMs: number
  /** Unused this long (and not streaming), a torrent is unloaded; its data stays. */
  idleMs: number
  /** The data of least-recently-used torrents is deleted above this. */
  cacheMaxBytes: number
  /** It is also deleted while the cache's filesystem is close to having less than this free. */
  minFreeBytes: number
  /** Keep sharing loaded, complete torrents until they have uploaded `ratio` times their size. */
  seeding: { enabled: boolean, ratio: number }
}

export const DEFAULT_LIVE: LiveOptions = {
  maxLoads: 4,
  extraTrackers: [],
  metadataTimeoutMs: 60_000,
  checkingTimeoutMs: 7_200_000,
  idleMs: 30 * 60_000,
  cacheMaxBytes: 50 * 1024 ** 3,
  minFreeBytes: 1024 ** 3,
  seeding: { enabled: true, ratio: 1 },
}

/**
 * No pieces are kept in memory: the OS page cache serves re-reads. WebTorrent's own cache reads a whole piece to answer a
 * 16 KiB peer request, and with peers wanting different pieces the few that fit are gone before the next request, which
 * read 16× what was uploaded (tools/scripts/measure-upload-reads.mjs).
 */
const STORE_CACHE_SLOTS = 0
/** How far ahead of a player's read pieces are marked critical, so a slow peer can't hold up the next ones. */
const CRITICAL_AHEAD_BYTES = 8 * 1024 * 1024
/** A player's read waiting this long for a piece is logged, at most once per torrent per STALL_LOG_EVERY_MS. */
const STALL_MS = 10_000
const STALL_LOG_EVERY_MS = 30_000
/** Seeded torrents kept loaded at once; extras being watched may exceed it until they finish. */
const MAX_SEEDED = 3
/** Upload cap while anything is streaming, so playback wins but the swarm still gets some bytes. */
const PLAYBACK_UPLOAD_BYTES_PER_SEC = 128 * 1024
/** In a torrent's folder: the pieces it has, and its files' mtimes when that was true. */
const RESUME_FILE = 'resume.json'
/** A seeded torrent with no peers and no upload for this long is unloaded; its data stays. */
const SEED_IDLE_MS = 24 * 60 * 60_000
/**
 * A torrent used this recently is not deleted. Players read in bursts, so a video being watched often has no stream open;
 * the player's status poll keeps it in use, and a background tab may be throttled to one poll a minute.
 */
const RECENT_USE_MS = 2 * 60_000

export interface TorrentEngineOptions {
  logger?: Logger
  metrics?: Metrics
  /** Torrent data and saved metadata, one folder per info hash. */
  dir: string
  /** TCP and DHT port; 0 picks a free one. */
  port: number
  dht: boolean
  lsd: boolean
  live?: () => LiveOptions
  /** How often idle torrents are unloaded and the cache is trimmed. */
  housekeepingMs?: number
  /** How often free disk space is checked, to trim the cache before the next housekeeping. */
  diskCheckMs?: number
  /** Torrents used this recently are never deleted. */
  recentUseMs?: number
  /** How long a read waits for a piece before it counts as stalled. */
  stallMs?: number
}

export interface TorrentFile {
  name: string
  path: string
  length: number
  /** MIME type from the file name. */
  type: string
  /**
   * Bytes start..end (inclusive), as they arrive from peers. Aborting `signal` stops waiting for a missing piece.
   * status() can report what a read with a `tag` is waiting for.
   */
  read: (start: number, end: number, signal: AbortSignal, tag?: string) => AsyncGenerator<Uint8Array>
}

export interface Torrent {
  infoHash: string
  name: string
  /** Creation date from the metadata, if any. */
  created: Date | null
  files: TorrentFile[]
}

export interface TorrentInfo {
  infoHash: string
  name: string
  files: ListedFile[]
  warning: string | null
}

export interface TorrentEngine {
  /** A file list from a ready torrent or saved metadata; activates only torrents whose metadata is not cached. */
  info: (id: string | Uint8Array) => Promise<TorrentInfo>
  /** Adds (or reuses) a torrent by magnet, info hash or .torrent bytes and waits for its file list. Nothing is selected for download. */
  add: (id: string | Uint8Array, context?: OperationContext) => Promise<Torrent>
  /** A loaded torrent, re-adding it by info hash if it was unloaded. */
  get: (infoHash: string, context?: OperationContext) => Promise<Torrent>
  /** A file of a torrent, loading the torrent if needed. */
  file: (infoHash: string, idx: number, context?: OperationContext) => Promise<TorrentFile>
  /** The file list as the pages show it, with a content warning; warnings are remembered for knownWarning(). */
  describe: (torrent: Torrent) => TorrentInfo
  /** A warning from a file list seen earlier, so search results can show it. */
  knownWarning: (infoHash: string) => string | null
  /**
   * Live view of a loaded torrent; never loads one. With `idx`, adds that file's ranges and keeps the torrent loaded, and
   * `waitFor` adds what reads of the file with those tags are waiting for, measured over `need` bytes.
   */
  status: (infoHash: string, options?: { idx?: number | undefined, waitFor?: readonly string[] | undefined, need?: number | undefined }) => TorrentActivity & { wait?: ReadWait | null }
  /** Torrents with metadata in the cache, most recently used first. Listing them never loads or counts as use. */
  recent: (limit?: number) => Promise<RecentTorrent[]>
  /** Counts a stream of a torrent's bytes, which keeps it loaded; call the returned function when it ends. */
  openStream: (infoHash: string) => () => void
  /** Busy loading slots, loaded and seeded torrents and total upload speed (bytes/s), for the Debug page. */
  /** `inUse`: loaded torrents that are read now or were in the last 2 minutes. */
  stats: () => { loads: { used: number, limit: number }, loaded: number, inUse: number, seeded: number, uploadSpeed: number }
  /** Bytes the torrent cache holds on disk. */
  cacheBytes: () => Promise<number>
  /**
   * Deletes the data of every torrent not being streamed, loaded or used recently, unloading it first. Saved metadata stays.
   */
  clearCache: () => Promise<Evicted>
  /** Unloads idle torrents and evicts folders above the cache limits. Runs on a timer; exposed for tests. */
  housekeeping: () => Promise<void>
  /** Stops the timer and destroys the client, closing its ports and connections. Data on disk stays. */
  close: () => Promise<void>
}

const INFO_HASH = /^[a-f0-9]{40}$/

async function parseId (id: string | Uint8Array): Promise<ParsedTorrent> {
  try {
    const parsed = await parseTorrent(id)
    if (parsed?.infoHash && INFO_HASH.test(parsed.infoHash)) return parsed
  } catch {}
  throw new InvalidTorrentError('Not a valid magnet, info hash or torrent file')
}

/**
 * `work`, or the signal's reason if it aborts first. Not Promise.race with one promise for the whole read: that promise
 * keeps every result it was raced against until it settles, which held all the bytes a stream had sent.
 */
function abortable<T> (work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason as Error)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** What a read does around each wait for data: see `playbackHooks`. */
interface ReadHooks {
  waiting: () => () => void
  delivered: (next: number) => void
}

/** Audio types WebTorrent's MIME table lacks (m4b) or names in a way <audio> may refuse (flac, aac). */
const AUDIO_TYPES: Readonly<Record<string, string>> = { '.m4b': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac' }

/** Bytes start..end (inclusive) of a torrent file. WebTorrent reads end=0 as "to the end", so cap the bytes ourselves. */
async function * fileBytes (file: WtFile, start: number, end: number, signal: AbortSignal, reader: Reader | null, hooks: ReadHooks | null): AsyncGenerator<Uint8Array> {
  let next = start
  let left = end - start + 1
  const iterator = file[Symbol.asyncIterator]({ start, end: Math.max(end, 1) })
  try {
    while (left > 0) {
      // WebTorrent's stream wrapper can wait forever for a missing piece even
      // after destroy(). Stop waiting on abort and release its selection.
      if (reader) reader.pendingSince = Date.now()
      const arrived = hooks?.waiting()
      const { value: chunk, done } = await abortable(iterator.next(), signal).finally(arrived)
      if (reader) reader.pendingSince = null
      if (done) return
      const piece = chunk.length > left ? chunk.subarray(0, left) : chunk
      left -= piece.length
      if (reader) reader.next += piece.length
      next += piece.length
      if (left > 0) hooks?.delivered(next)
      yield piece
    }
  } finally {
    await iterator.return?.()
  }
}

export function createTorrentEngine ({ dir, port, dht, lsd, live = () => DEFAULT_LIVE, housekeepingMs = 60_000, diskCheckMs = 5000, recentUseMs = RECENT_USE_MS, stallMs = STALL_MS, logger = noopLogger, metrics = noopMetrics }: TorrentEngineOptions): TorrentEngine {
  let stopping = false
  const runLoad = createLimiter(() => live().maxLoads, () => { metrics.reject('torrent', 'capacity'); logger.warn('resource.rejected', { resource: 'torrent', reason: 'capacity' }); return new EngineBusyError('Torrent initialization is busy. Try again shortly.') })
  const client = new WebTorrent({
    torrentPort: port,
    dhtPort: 0, // uTP takes the UDP side of the peer port; the DHT uses a port of its own
    dht,
    lsd,
    natUpnp: false, // inside Docker; publish the port in Compose instead
    natPmp: false,
  })
  client.on('error', (err: Error) => logger.error('torrent.client.failed', { err }))

  const lastUsed = new Map<string, number>() // infoHash -> ms
  const stamped = new Map<string, number>() // infoHash -> ms the folder's mtime was last set
  const openStreams = new Map<string, number>() // infoHash -> number of open streams
  const seeded = new Map<string, number>() // infoHash -> ms of last peer or upload, oldest seeded first
  const uploadedBefore = new Map<string, number>() // infoHash -> bytes uploaded in earlier loads, from seed.json
  const uploadedSaved = new Map<string, number>() // infoHash -> total last written to seed.json
  const jobIds = new Map<string, string>()
  const pending = new Map<string, Promise<Torrent>>() // infoHash -> load waiting for metadata
  // Notes from file lists we've seen, so later searches show them even when the title looks playable
  const warnings = new Map<string, string>()
  const handles = new WeakMap<WtTorrent, Torrent>()
  const readers = new WeakMap<WtFile, Set<Reader>>() // tagged reads in progress

  /** Why each torrent went away, for the reads still waiting on it. */
  const gone = new WeakMap<WtTorrent, AbortSignal>()
  const stallLogged = new Map<string, number>() // infoHash -> ms

  const swarm = (t: WtTorrent): { downloadSpeed: number, peers: number, unchoked: number, incoming: number, progress: number } => ({
    downloadSpeed: Math.round(t.downloadSpeed),
    peers: t.wires.length,
    unchoked: t.wires.filter(w => !w.peerChoking).length,
    incoming: t.wires.filter(w => w.type?.endsWith('Incoming')).length,
    progress: t.progress,
  })

  /** For a player's read: log long waits, hurry the pieces coming up and have the next one off the disk early. */
  function playbackHooks (t: WtTorrent, file: WtFile, end: number): ReadHooks {
    const last = Math.floor((file.offset + end) / t.pieceLength)
    const ahead = Math.max(2, Math.ceil(CRITICAL_AHEAD_BYTES / t.pieceLength))
    const fields = { torrentId: t.infoHash, fileIndex: t.files.indexOf(file) }
    return {
      waiting () {
        const since = performance.now()
        let logged = false
        const timer = setTimeout(() => {
          const now = Date.now()
          if (now - (stallLogged.get(t.infoHash) ?? 0) < STALL_LOG_EVERY_MS) return
          stallLogged.set(t.infoHash, now)
          logged = true
          logger.warn('torrent.read.stalled', { ...fields, durationMs: performance.now() - since, ...swarm(t) })
        }, stallMs)
        return () => {
          clearTimeout(timer)
          if (logged) logger.info('torrent.read.resumed', { ...fields, durationMs: performance.now() - since })
        }
      },
      delivered (next) {
        if (t.destroyed) return
        const piece = Math.floor((file.offset + next) / t.pieceLength)
        t.critical(piece, Math.min(last, piece + ahead))
        // Puts it in the OS page cache, so the disk's latency overlaps with sending the current piece
        if (piece < last && t.bitfield.get(piece + 1)) t.store.get(piece + 1, () => {})
      },
    }
  }

  async function * tracked (t: WtTorrent, file: WtFile, start: number, end: number, signal: AbortSignal, tag?: string): AsyncGenerator<Uint8Array> {
    // A torrent destroyed by an error never delivers the piece a read is waiting for
    const stop = new AbortController()
    const lost = gone.get(t)
    const abort = (): void => stop.abort(signal.aborted ? signal.reason : lost?.reason)
    for (const s of [signal, lost]) {
      if (s?.aborted) abort()
      else s?.addEventListener('abort', abort, { once: true })
    }
    const reader: Reader | null = tag ? { tag, next: start, pendingSince: null, anchor: null } : null
    const open = readers.get(file) ?? new Set<Reader>()
    if (reader) readers.set(file, open.add(reader))
    try {
      yield * fileBytes(file, start, end, stop.signal, reader, reader ? playbackHooks(t, file, end) : null)
    } finally {
      if (reader) open.delete(reader)
      signal.removeEventListener('abort', abort)
      lost?.removeEventListener('abort', abort)
    }
  }

  function touch (ih: string): void {
    const now = Date.now()
    lastUsed.set(ih, now)
    // The folder mtime is the LRU key for cache eviction, so it survives restarts. Written at most once a minute,
    // counted from the last write: counted from the last use, continuous use would never write it again.
    if (now - (stamped.get(ih) ?? 0) < 60_000) return
    stamped.set(ih, now)
    fs.utimes(path.join(dir, ih), new Date(now), new Date(now)).catch(() => {})
  }

  const find = (ih: string): WtTorrent | undefined => client.torrents.find(t => t.infoHash === ih)

  const busy = (ih: string): boolean => !!openStreams.get(ih) || pending.has(ih)
  /** Not to be deleted. */
  const inUse = (ih: string): boolean => busy(ih) || Date.now() - (lastUsed.get(ih) ?? -Infinity) < recentUseMs

  // WebTorrent's `uploaded` counts from zero for each added torrent, so earlier loads' bytes come from seed.json
  const uploadedTotal = (t: WtTorrent): number => (uploadedBefore.get(t.infoHash) ?? 0) + t.uploaded
  const ratioReached = (t: WtTorrent): boolean => uploadedTotal(t) / t.length >= live().seeding.ratio

  async function saveUploaded (t: WtTorrent): Promise<void> {
    const ih = t.infoHash
    if (!uploadedBefore.has(ih)) return
    const total = uploadedTotal(t)
    if (total === uploadedSaved.get(ih)) return
    uploadedSaved.set(ih, total)
    await fs.mkdir(path.join(dir, ih), { recursive: true })
      .then(() => fs.writeFile(path.join(dir, ih, 'seed.json'), JSON.stringify({ uploaded: total })))
      .catch((err: unknown) => logger.error('torrent.seed.save.failed', { err, torrentId: ih }))
  }

  /** Starts seeding a loaded torrent whose data is all on disk and that is still under the ratio. */
  function seed (t: WtTorrent): void {
    if (!live().seeding.enabled || seeded.has(t.infoHash) || !t.ready || !t.length) return
    if (!(t.done || t.progress === 1) || ratioReached(t)) return
    seeded.set(t.infoHash, Date.now())
  }

  const unloading = new Map<WtTorrent, Promise<void>>()
  /** Saves the upload total, then destroys the handle; the data stays on disk. Callers that overlap share one unload. */
  function unload (t: WtTorrent, reason: string): Promise<void> {
    let work = unloading.get(t)
    if (!work) {
      work = destroy(t, reason).finally(() => unloading.delete(t))
      unloading.set(t, work)
    }
    return work
  }

  async function destroy (t: WtTorrent, reason: string): Promise<void> {
    await saveUploaded(t)
    // A failed load destroys its own torrent, and destroying twice never calls back
    if (!client.torrents.includes(t)) return
    seeded.delete(t.infoHash)
    logger.info('torrent.unloaded', { torrentId: t.infoHash, reason })
    // A torrent still being verified doesn't know yet what it has
    const has = t.ready ? snapshot(t) : null
    // Wait for its files to close before anything deletes them, or their mtimes are read
    await new Promise<void>(resolve => t.destroy(() => resolve()))
    if (has) await saveResume(path.join(dir, t.infoHash), has)
  }

  /** Which pieces a loaded torrent has, taken before it can be destroyed. */
  function snapshot (t: WtTorrent): { bitfield: string, files: { path: string }[] } {
    return { bitfield: Buffer.from(t.bitfield.buffer!).toString('base64'), files: t.files.map(f => ({ path: f.path })) }
  }

  /** Records the pieces on disk with the files' mtimes, so a later load need not hash everything again. */
  async function saveResume (folder: string, { bitfield, files }: ReturnType<typeof snapshot>): Promise<void> {
    try {
      const resume = { bitfield, modtimes: await modtimes(folder, files) }
      await fs.writeFile(path.join(folder, RESUME_FILE), JSON.stringify(resume))
    } catch (err) {
      // A folder deleted meanwhile has nothing left to resume
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.error('torrent.resume.save.failed', { err })
    }
  }

  /** The saved pieces, if no file has changed since. Anything else (a crash mid-download, say) means hashing it all. */
  async function resumable (folder: string, files: { path: string }[]): Promise<Uint8Array | undefined> {
    try {
      const resume = JSON.parse(await fs.readFile(path.join(folder, RESUME_FILE), 'utf8')) as { bitfield: string, modtimes: unknown }
      if (JSON.stringify(resume.modtimes) !== JSON.stringify(await modtimes(folder, files))) return undefined
      return new Uint8Array(Buffer.from(resume.bitfield, 'base64'))
    } catch {
      return undefined
    }
  }

  /** Each file's mtime, or null for one not downloaded at all. */
  function modtimes (folder: string, files: { path: string }[]): Promise<(number | null)[]> {
    return Promise.all(files.map(f => fs.stat(path.join(folder, f.path)).then(s => s.mtime.getTime(), (err: unknown) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    })))
  }

  function handle (t: WtTorrent): Torrent {
    let h = handles.get(t)
    if (!h) {
      h = {
        infoHash: t.infoHash,
        name: t.name ?? t.infoHash,
        created: t.created ?? null,
        files: t.files.map(f => ({
          name: f.name,
          path: f.path,
          length: f.length,
          type: AUDIO_TYPES[path.extname(f.name).toLowerCase()] ?? f.type,
          read: (start, end, signal, tag) => tracked(t, f, start, end, signal, tag),
        })),
      }
      handles.set(t, h)
    }
    return h
  }

  const deleting = new Map<string, Promise<void>>() // infoHash -> its data being deleted
  const oversized = new Set<string>() // already reported as larger than the cache limit
  let evicting: Promise<unknown> = Promise.resolve()

  /** One eviction at a time, so two never work on the same folder. */
  function evictInTurn (limits: EvictLimits, policy: Pick<EvictPolicy, 'inUse' | 'seeded'>): Promise<Evicted> {
    const run = evicting.then(() => evict(dir, limits, {
      ...policy,
      unload: async name => {
        const t = find(name)
        if (t) await unload(t, limits.maxBytes < 0 ? 'cache-cleared' : 'evicted')
      },
      onOversized: (name, bytes) => {
        if (oversized.has(name)) return
        oversized.add(name)
        logger.warn('cache.limit.exceeded', { torrentId: name, bytes, limit: limits.maxBytes })
      },
      deleting: (name, done) => {
        deleting.set(name, done.catch(() => {}).finally(() => deleting.delete(name)))
      },
    }, logger))
    evicting = run.catch(() => {})
    return run
  }

  /** Brings the cache back within its limits. */
  function trim (): Promise<Evicted> {
    const { cacheMaxBytes, minFreeBytes } = live()
    return evictInTurn({ maxBytes: cacheMaxBytes, minFreeBytes }, {
      // Loaded torrents that aren't seeded keep their folders until they are unloaded as idle
      inUse: name => inUse(name) || (!!find(name) && !seeded.has(name)),
      seeded: name => seeded.has(name),
    })
  }

  async function load (ih: string, parsed: ParsedTorrent, existing: WtTorrent | undefined, log: Logger): Promise<Torrent> {
    await deleting.get(ih) // reading data that is being deleted would leave a broken torrent
    // Metadata saved on an earlier visit: no need to wait for peers to send it again
    const folder = path.join(dir, ih)
    const metaFile = path.join(folder, 'meta.torrent')
    // A part of the file, left by a crash, counts as none. A very short one even parses, as a bare info hash.
    const stored = await fs.readFile(metaFile).then(bytes => parseTorrent(bytes)).catch(() => null)
    const saved = stored?.infoHash === ih ? stored : null
    const savedUploaded = await fs.readFile(path.join(folder, 'seed.json'))
      .then(b => (JSON.parse(b.toString()) as { uploaded?: unknown }).uploaded).catch(() => 0)
    if (saved && !existing) parsed = saved
    const bitfield = saved && !existing ? await resumable(folder, parsed.files ?? []) : undefined
    const { extraTrackers, metadataTimeoutMs, checkingTimeoutMs } = live()
    const announce = announceList(parsed, extraTrackers)
    const extrasOnUnknown = !parsed.info && announce.length > (parsed.announce?.length ?? 0)
    parsed.announce = announce
    const addNew = (): WtTorrent => {
      const added = client.add(parsed, { path: folder, deselect: true, storeCacheSlots: STORE_CACHE_SLOTS, ...(bitfield ? { bitfield } : {}) })
      const before = typeof savedUploaded === 'number' && Number.isFinite(savedUploaded) && savedUploaded > 0 ? savedUploaded : 0
      uploadedBefore.set(ih, before)
      uploadedSaved.set(ih, before)
      added.on('done', () => seed(added))
      const lost = new AbortController()
      gone.set(added, lost.signal)
      let failure: Error | undefined
      added.on('error', (err: Error) => {
        failure = err
        logger.error('torrent.failed', { torrentId: ih, err })
      })
      added.on('close', () => {
        lost.abort(new TorrentFailedError(failure ? `The torrent failed: ${failure.message}` : 'The torrent was closed'))
        stallLogged.delete(ih)
        seeded.delete(ih)
        uploadedBefore.delete(ih)
        uploadedSaved.delete(ih)
      })
      return added
    }
    const torrent = existing ?? addNew()
    let checkingAt: number | undefined
    let result: ReturnType<typeof outcome> = 'success'
    try {
      await waitForTorrent(torrent, {
        metadataMs: metadataTimeoutMs,
        checkingMs: checkingTimeoutMs,
        onMetadata: () => {
          checkingAt ??= performance.now()
          log.debug('torrent.metadata.ready', { cacheClass: saved ? 'warm' : 'cold' })
          if (extrasOnUnknown && (torrent as { private?: boolean }).private) log.warn('torrent.private.extra_trackers')
        }
      })
    } catch (err) { result = outcome(err); throw err } finally {
      if (checkingAt !== undefined) {
        const durationMs = performance.now() - checkingAt
        metrics.job('verification', result, durationMs / 1000)
        log.info('torrent.verification.completed', { durationMs, outcome: result, resumed: bitfield !== undefined })
      }
    }
    log.info('torrent.ready', { cacheClass: saved ? 'warm' : 'cold' })
    // Both finish before the load does: a torrent that can be deleted must already have the metadata that deleting keeps
    if (!saved) {
      await fs.mkdir(folder, { recursive: true })
        .then(() => fs.writeFile(`${metaFile}.tmp`, torrent.torrentFile))
        .then(() => fs.rename(`${metaFile}.tmp`, metaFile))
        .catch((err: unknown) => logger.error('torrent.metadata.save.failed', { err }))
    }
    await saveResume(folder, snapshot(torrent))
    seed(torrent)
    return handle(torrent)
  }

  async function add (id: string | Uint8Array, context?: OperationContext): Promise<Torrent> {
    const parsed = await parseId(id)
    const ih = parsed.infoHash
    touch(ih)

    const existing = find(ih)
    if (existing?.ready) return handle(existing)
    const waiting = pending.get(ih)
    if (waiting) { context?.logger.info('torrent.job.joined', { jobId: jobIds.get(ih) }); return waiting }
    // Publish the whole initialization job before its first filesystem await.
    // Player title/probe requests often arrive together on a cold cache.
    const jobId = randomUUID()
    jobIds.set(ih, jobId)
    const job = observeJob(logger, metrics, 'torrent', async log => await runLoad(() => load(ih, parsed, existing, log)), { jobId, torrentId: ih }, context, () => stopping)
    pending.set(ih, job)
    try {
      return await job
    } finally {
      if (pending.get(ih) === job) { pending.delete(ih); jobIds.delete(ih) }
    }
  }

  async function get (ih: string, context?: OperationContext): Promise<Torrent> {
    if (!INFO_HASH.test(ih)) throw new InvalidTorrentError('Bad info hash')
    const loaded = find(ih)
    const torrent = loaded?.ready ? handle(loaded) : await add(ih, context)
    touch(ih)
    return torrent
  }

  async function housekeeping (): Promise<void> {
    const { idleMs, seeding } = live()
    // -1 turns the throttle off (0 would stop uploads), so an idle server gives back freely
    client.throttleUpload(seeding.enabled && openStreams.size ? PLAYBACK_UPLOAD_BYTES_PER_SEC : -1)
    await Promise.all(client.torrents.map(saveUploaded))

    if (!seeding.enabled) {
      // Torrents being watched stay loaded and fall back to the playback idle timeout
      for (const t of client.torrents.filter(t => seeded.has(t.infoHash))) {
        seeded.delete(t.infoHash)
        if (!busy(t.infoHash)) await unload(t, 'seeding-disabled')
      }
    } else {
      for (const t of client.torrents) seed(t)
      const now = Date.now()
      for (const t of client.torrents.filter(t => seeded.has(t.infoHash))) {
        const ih = t.infoHash
        if (ratioReached(t)) {
          seeded.delete(ih)
          if (!busy(ih)) await unload(t, 'seeding-ratio')
        } else if (t.numPeers || t.uploadSpeed) {
          seeded.set(ih, now)
        } else if (!busy(ih) && now - Math.max(seeded.get(ih) ?? 0, lastUsed.get(ih) ?? 0) > SEED_IDLE_MS) {
          await unload(t, 'seeding-idle')
        }
      }
      // Oldest first; the cap stays soft while the extras are being watched
      let extra = seeded.size - MAX_SEEDED
      for (const ih of [...seeded.keys()]) {
        if (extra <= 0) break
        const t = find(ih)
        if (!t || busy(ih)) continue
        await unload(t, 'seeding-cap')
        extra--
      }
    }

    for (const t of [...client.torrents]) {
      if (seeded.has(t.infoHash)) continue
      const idle = Date.now() - (lastUsed.get(t.infoHash) ?? 0) > idleMs
      if (idle && !busy(t.infoHash)) await unload(t, 'idle')
    }
    for (const t of client.torrents) {
      if (t.ready && !t.done && inUse(t.infoHash)) logger.info('torrent.transfer', { torrentId: t.infoHash, ...swarm(t) })
    }
    await trim()
  }

  let housekeepingRunning = false
  const timer = setInterval(() => {
    if (housekeepingRunning) return
    housekeepingRunning = true
    housekeeping()
      .catch((err: unknown) => logger.error('cache.housekeeping.failed', { err }))
      .finally(() => { housekeepingRunning = false })
  }, housekeepingMs)
  timer.unref()

  let diskCheckRunning = false
  /** A download can use up the headroom long before the next housekeeping, so free space is watched more often. */
  const diskTimer = setInterval(() => {
    if (diskCheckRunning) return
    diskCheckRunning = true
    shortfall(dir, live().minFreeBytes)
      .then(async short => { if (short > 0) await trim() })
      .catch((err: unknown) => logger.error('cache.housekeeping.failed', { err }))
      .finally(() => { diskCheckRunning = false })
  }, diskCheckMs)
  diskTimer.unref()

  let closing: Promise<void> | null = null

  function describe (torrent: TorrentLike & { infoHash: string }): TorrentInfo {
    const files = listFiles(torrent)
    const warning = contentWarning(files)
    warnings.delete(torrent.infoHash)
    if (warning) warnings.set(torrent.infoHash, warning)
    if (warnings.size > 5000) warnings.delete(warnings.keys().next().value!)
    return { infoHash: torrent.infoHash, name: torrent.name, files, warning }
  }

  return {
    async info (id) {
      const { infoHash } = await parseId(id)
      touch(infoHash)
      const loaded = find(infoHash)
      if (loaded?.ready) return describe(handle(loaded))
      const saved = await fs.readFile(path.join(dir, infoHash, 'meta.torrent'))
        .then(bytes => parseTorrent(bytes)).catch(() => null)
      if (saved?.infoHash === infoHash && saved.files) {
        return describe({ infoHash, name: saved.name ?? infoHash, files: saved.files })
      }
      return describe(await add(id))
    },
    add,
    get,
    async file (ih, idx, context) {
      const file = (await get(ih, context)).files[idx]
      if (!file) throw new NoSuchFileError('No such file in this torrent')
      return file
    },
    describe,
    knownWarning: ih => warnings.get(ih) ?? null,
    status (ih, { idx, waitFor, need } = {}) {
      const t = find(ih)
      if (!t?.ready) return { loaded: false }
      const watched = idx !== undefined && !!t.files[idx]
      if (watched) touch(ih)
      const out = activity(t, openStreams.get(ih) ?? 0, watched ? idx : undefined)
      if (!watched || !waitFor) return out
      const file = t.files[idx]!
      return { ...out, wait: readWait(t, file, readers.get(file) ?? [], waitFor, need) }
    },
    recent: (limit = 20) => listCached(dir, limit, ih => lastUsed.get(ih) ?? 0),
    openStream (ih) {
      openStreams.set(ih, (openStreams.get(ih) ?? 0) + 1)
      let open = true
      return () => {
        if (!open) return
        open = false
        const remaining = (openStreams.get(ih) || 1) - 1
        if (remaining) openStreams.set(ih, remaining)
        else openStreams.delete(ih)
        touch(ih)
      }
    },
    stats: () => ({
      loads: runLoad.stats(),
      loaded: client.torrents.length,
      inUse: client.torrents.filter(t => inUse(t.infoHash)).length,
      seeded: seeded.size,
      uploadSpeed: client.torrents.reduce((sum, t) => sum + t.uploadSpeed, 0),
    }),
    async cacheBytes () {
      const names = await fs.readdir(dir).catch(() => [])
      let total = 0
      for (const name of names) total += await dirBytes(path.join(dir, name))
      return total
    },
    housekeeping,
    clearCache: () => evictInTurn({ maxBytes: -1 }, { inUse, seeded: () => true /* unload whatever is loaded */ }),
    close () {
      stopping = true
      clearInterval(timer)
      clearInterval(diskTimer)
      closing ??= Promise.all(client.torrents.map(t => unload(t, 'shutdown'))).then(() => new Promise<void>(resolve => {
        client.destroy(err => {
          if (err) logger.error('torrent.close.failed', { err })
          resolve()
        })
      }))
      return closing
    },
  }
}
