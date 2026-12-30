import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import parseTorrent, { toTorrentFile } from 'parse-torrent'
import WebTorrent from 'webtorrent'
import { createTorrentEngine, DEFAULT_LIVE } from './engine.ts'
import type { LiveOptions, TorrentEngine, TorrentEngineOptions } from './engine.ts'
import type { Logger } from '@magplay/observability'
import { InvalidTorrentError, NoSuchFileError, TorrentFailedError } from './errors.ts'
import { dirBytes } from './store.ts'

const PIECE = 16384

/** A .torrent for `data` as one file, with real piece hashes, so data already on disk verifies without peers. */
async function torrentFor (name: string, data: Buffer): Promise<{ bytes: Uint8Array, infoHash: string }> {
  const hashes = []
  for (let i = 0; i < data.length; i += PIECE) hashes.push(createHash('sha1').update(data.subarray(i, i + PIECE)).digest())
  const bytes = toTorrentFile({ info: { name, length: data.length, 'piece length': PIECE, pieces: Buffer.concat(hashes) } })
  return { bytes, infoHash: (await parseTorrent(bytes)).infoHash }
}

async function setup (t: { after: (fn: () => Promise<void>) => void }, live = DEFAULT_LIVE, options: Partial<TorrentEngineOptions> = {}): Promise<{ dir: string, engine: TorrentEngine }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-engine-'))
  // Recent use protects a torrent from deletion; most tests delete what they have just loaded
  const engine = createTorrentEngine({ dir, port: 0, dht: false, lsd: false, live: () => live, recentUseMs: 0, ...options })
  t.after(async () => {
    await engine.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  return { dir, engine }
}

/** Cache folders that still hold something besides saved metadata, by name. */
async function holding (dir: string): Promise<string[]> {
  const names = []
  for (const name of await fs.readdir(dir)) if ((await fs.readdir(path.join(dir, name))).some(entry => entry !== 'meta.torrent')) names.push(name)
  return names.sort()
}

const collect = async (chunks: AsyncIterable<Uint8Array>): Promise<Buffer> => {
  const out = []
  for await (const chunk of chunks) out.push(chunk)
  return Buffer.concat(out)
}

test('a torrent whose data is on disk loads without peers, reads byte ranges and saves its metadata', async t => {
  const { dir, engine } = await setup(t)
  const data = Buffer.alloc(3 * PIECE + 100)
  for (let i = 0; i < data.length; i++) data[i] = i % 251
  const { bytes, infoHash } = await torrentFor('sample.bin', data)
  await fs.mkdir(path.join(dir, infoHash))
  await fs.writeFile(path.join(dir, infoHash, 'sample.bin'), data)

  const torrent = await engine.add(bytes)
  assert.deepEqual(await engine.info(infoHash), engine.describe(torrent))
  assert.equal(torrent.infoHash, infoHash)
  assert.equal(engine.describe(torrent).files[0]?.name, 'sample.bin')
  const file = await engine.file(infoHash, 0)
  assert.equal(file.length, data.length)
  assert.deepEqual(await collect(file.read(PIECE - 10, PIECE + 9, AbortSignal.timeout(5000))), data.subarray(PIECE - 10, PIECE + 10))
  await assert.rejects(engine.file(infoHash, 1), NoSuchFileError)

  const status = engine.status(infoHash, { idx: 0 })
  assert.ok(status.loaded && status.file?.progress === 1 && status.activeStreams === 0)
  const done = engine.openStream(infoHash)
  assert.ok(engine.status(infoHash).loaded && engine.stats().loaded === 1)
  const streaming = engine.status(infoHash)
  assert.equal(streaming.loaded && streaming.activeStreams, 1)
  done()
  done() // releasing twice counts once
  const after = engine.status(infoHash)
  assert.equal(after.loaded && after.activeStreams, 0)

  // The metadata is saved, so recent() lists it and a restart needs no peers for it
  for (let i = 0; i < 50 && !(await fs.stat(path.join(dir, infoHash, 'meta.torrent')).catch(() => null)); i++) await new Promise(resolve => setTimeout(resolve, 10))
  const [recent] = await engine.recent()
  assert.equal(recent?.infoHash, infoHash)
  assert.equal(recent.name, 'sample.bin')
  assert.ok(recent.onDisk > 0 && recent.onDisk <= data.length)

  await engine.close()
  const restarted = createTorrentEngine({ dir, port: 0, dht: false, lsd: false })
  t.after(() => restarted.close())
  assert.deepEqual(await restarted.info(infoHash), engine.describe(torrent))
  assert.equal(restarted.stats().loaded, 0)
  const restored = await restarted.file(infoHash, 0)
  assert.deepEqual(await collect(restored.read(0, 9, AbortSignal.timeout(5000))), data.subarray(0, 10))
})

test('a truncated meta.torrent is treated as absent and saved again', async t => {
  const { dir, engine } = await setup(t)
  // Cut at 40 bytes the file doesn't parse; at 20 it parses as a bare info hash, of the wrong torrent
  for (const length of [40, 20]) {
    const data = Buffer.alloc(PIECE, length)
    const { bytes, infoHash } = await torrentFor(`cut-${length}.bin`, data)
    const folder = path.join(dir, infoHash)
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, `cut-${length}.bin`), data)
    await fs.writeFile(path.join(folder, 'meta.torrent'), bytes.subarray(0, length))

    await engine.add(bytes)
    assert.equal((await parseTorrent(await fs.readFile(path.join(folder, 'meta.torrent')))).infoHash, infoHash)
    assert.deepEqual((await fs.readdir(folder)).filter(entry => entry.startsWith('meta.')), ['meta.torrent'])
  }
})

test('a long read lets go of the bytes it has already yielded', async t => {
  const { dir, engine } = await setup(t)
  const data = Buffer.alloc(32 * PIECE, 1)
  const { bytes, infoHash } = await torrentFor('long.bin', data)
  await fs.mkdir(path.join(dir, infoHash))
  await fs.writeFile(path.join(dir, infoHash, 'long.bin'), data)
  await engine.add(bytes)
  const file = await engine.file(infoHash, 0)

  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  const yielded: WeakRef<Uint8Array>[] = []
  const reader = file.read(0, data.length - 1, AbortSignal.timeout(5000))
  // Not for await: the read must still be open when the memory is checked
  for (let i = 0; i < 24; i++) {
    const result = await reader.next()
    assert.ok(!result.done)
    yielded.push(new WeakRef(result.value))
  }
  await new Promise(resolve => setImmediate(resolve)) // a WeakRef keeps its target until the current job ends
  gc()
  const held = yielded.filter(ref => ref.deref()).length
  await reader.return(undefined)
  assert.ok(held <= 4, `${held} of 24 yielded chunks are still held`)
})

test('saved file lists are available without data, peers or a free initialization slot', async t => {
  const { dir, engine } = await setup(t, { ...DEFAULT_LIVE, maxLoads: 0 })
  const bytes = toTorrentFile({
    info: {
      name: 'Season',
      files: [
        { length: 100, path: ['Season.S01E02.mkv'] },
        { length: 100, path: ['Season.S01E01.mkv'] },
        { length: 100, path: ['notes.txt'] },
      ],
      'piece length': PIECE,
      pieces: Buffer.alloc(20),
    }
  })
  const { infoHash } = await parseTorrent(bytes)
  const folder = path.join(dir, infoHash)
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, 'meta.torrent'), bytes)
  const info = await engine.info(infoHash)
  assert.equal(info.name, 'Season')
  assert.equal(info.warning, null)
  assert.deepEqual(info.files.map(f => [f.idx, f.name, f.size]), [
    [1, 'Season.S01E01.mkv', 100],
    [0, 'Season.S01E02.mkv', 100],
    [2, 'notes.txt', 100],
  ])
  assert.deepEqual(await engine.info(`magnet:?xt=urn:btih:${infoHash}`), info)
  assert.deepEqual(engine.status(infoHash), { loaded: false })
  assert.equal(engine.stats().loads.used, 0)
  assert.equal(engine.stats().loaded, 0)
})

test('uncached file lists still load and remember content warnings', async t => {
  const { dir, engine } = await setup(t)
  const { bytes, infoHash } = await torrentFor('notes.txt', Buffer.from('notes'))
  const info = await engine.info(bytes)
  assert.equal(info.infoHash, infoHash)
  assert.equal(info.warning, 'Download only · no video or audio files')
  assert.equal(engine.knownWarning(infoHash), info.warning)
  assert.equal(engine.stats().loaded, 1)
  await assert.rejects(engine.info('../bad'), InvalidTorrentError)
  // Let WebTorrent's asynchronous file-stat callback finish before destroying it.
  for (let i = 0; i < 100; i++) {
    if (await fs.stat(path.join(dir, infoHash, 'resume.json')).catch(() => null)) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(await fs.stat(path.join(dir, infoHash, 'resume.json')))
})

test('invalid ids and unknown torrents fail clearly; status never loads a torrent', async t => {
  const { engine } = await setup(t)
  await assert.rejects(engine.add('not a torrent'), InvalidTorrentError)
  await assert.rejects(engine.get('bad'), InvalidTorrentError)
  assert.deepEqual(engine.status('a'.repeat(40)), { loaded: false })
  assert.equal(engine.knownWarning('a'.repeat(40)), null)
  assert.deepEqual(engine.stats(), { loads: { used: 0, limit: DEFAULT_LIVE.maxLoads }, loaded: 0, inUse: 0, seeded: 0, uploadSpeed: 0 })
})

const exists = (p: string): Promise<boolean> => fs.stat(p).then(() => true, () => false)
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5))

/** Puts `data` on disk (only its first piece when `partial`) and loads it, waiting for the metadata files it writes. */
async function load (engine: TorrentEngine, dir: string, name: string, { partial = false, uploaded }: { partial?: boolean, uploaded?: number } = {}): Promise<{ infoHash: string, folder: string, length: number }> {
  const data = Buffer.alloc(3 * PIECE + 100, name)
  const { bytes, infoHash } = await torrentFor(name, data)
  const folder = path.join(dir, infoHash)
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, name), partial ? Buffer.concat([data.subarray(0, PIECE), Buffer.alloc(data.length - PIECE)]) : data)
  if (uploaded !== undefined) await fs.writeFile(path.join(folder, 'seed.json'), JSON.stringify({ uploaded }))
  await engine.add(bytes)
  for (let i = 0; i < 100 && !(await exists(path.join(folder, 'resume.json')) && await exists(path.join(folder, 'meta.torrent'))); i++) await tick()
  return { infoHash, folder, length: data.length }
}

const seedingLive = (overrides: Partial<LiveOptions> = {}): LiveOptions => ({ ...DEFAULT_LIVE, seeding: { enabled: true, ratio: 1 }, ...overrides })

test('with seeding off, uploads are not throttled and completed torrents unload on the playback idle timeout', async t => {
  const throttle = t.mock.method(WebTorrent.prototype, 'throttleUpload')
  const { dir, engine } = await setup(t, { ...DEFAULT_LIVE, idleMs: 0, seeding: { enabled: false, ratio: 1 } })
  const { folder } = await load(engine, dir, 'done.bin')
  assert.equal(engine.stats().seeded, 0)
  await tick()
  await engine.housekeeping()
  assert.equal(throttle.mock.calls.at(-1)?.arguments[0], -1)
  assert.equal(engine.stats().loaded, 0)
  assert.ok(await exists(folder))
})

test('a completed torrent keeps seeding past the playback idle timeout until seeding is turned off', async t => {
  const live = seedingLive({ idleMs: 0 })
  const { dir, engine } = await setup(t, live)
  const { folder } = await load(engine, dir, 'seed.bin')
  await tick()
  await engine.housekeeping()
  assert.deepEqual([engine.stats().loaded, engine.stats().seeded], [1, 1])

  live.seeding = { enabled: false, ratio: 1 }
  await engine.housekeeping()
  assert.deepEqual([engine.stats().loaded, engine.stats().seeded], [0, 0])
  assert.ok(await exists(folder))
})

test('reaching the ratio unloads the torrent, keeps its data and remembers the uploaded bytes', async t => {
  const live = seedingLive()
  const { dir, engine } = await setup(t, live)
  const half = (3 * PIECE + 100) / 2
  const { infoHash, folder } = await load(engine, dir, 'ratio.bin', { uploaded: half })
  assert.equal(engine.stats().seeded, 1)

  live.seeding = { enabled: true, ratio: 0.5 }
  await engine.housekeeping()
  assert.deepEqual([engine.stats().loaded, engine.stats().seeded], [0, 0])
  assert.ok(await exists(path.join(folder, 'ratio.bin')))
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder, 'seed.json'), 'utf8')), { uploaded: half })

  // A higher ratio lets the next load seed it again
  live.seeding = { enabled: true, ratio: 2 }
  const resume = path.join(folder, 'resume.json')
  const written = (await fs.stat(resume, { bigint: true })).mtimeNs
  await engine.get(infoHash)
  assert.equal(engine.stats().seeded, 1)
  for (let i = 0; i < 100 && (await fs.stat(resume, { bigint: true })).mtimeNs === written; i++) await tick()
})

test('a partially downloaded torrent is not seeded', async t => {
  const { dir, engine } = await setup(t, seedingLive({ idleMs: 0 }))
  await load(engine, dir, 'partial.bin', { partial: true })
  assert.equal(engine.stats().seeded, 0)
  await tick()
  await engine.housekeeping()
  assert.deepEqual([engine.stats().loaded, engine.stats().seeded], [0, 0])
})

test('the seeding cap and cache eviction never unload or delete a torrent with an open stream', async t => {
  const live = seedingLive()
  const { dir, engine } = await setup(t, live)
  const torrents = []
  for (const name of ['a.bin', 'b.bin', 'c.bin', 'd.bin']) torrents.push(await load(engine, dir, name))
  const [watched, oldest] = torrents
  const done = engine.openStream(watched!.infoHash)
  assert.equal(engine.stats().seeded, 4)

  await engine.housekeeping()
  assert.deepEqual([engine.stats().loaded, engine.stats().seeded], [3, 3])
  assert.equal(engine.status(watched!.infoHash).loaded, true)
  assert.equal(engine.status(oldest!.infoHash).loaded, false)
  for (const { folder } of torrents) assert.ok(await exists(folder))

  live.cacheMaxBytes = 1
  await engine.housekeeping()
  assert.deepEqual([engine.stats().loaded, engine.stats().seeded], [1, 1])
  assert.deepEqual(await holding(dir), [watched!.infoHash])
  done()
})

test('eviction removes other cached data before seeded data, and seeded data when still over the limit', async t => {
  const live = seedingLive()
  const { dir, engine } = await setup(t, live)
  const seededTorrent = await load(engine, dir, 'kept.bin')
  const other = path.join(dir, 'b'.repeat(40))
  await fs.mkdir(other)
  await fs.writeFile(path.join(other, 'data'), Buffer.alloc(65536, 1))
  // Plain LRU would delete the seeded folder first
  await fs.utimes(seededTorrent.folder, new Date(1000), new Date(1000))
  await fs.utimes(other, new Date(2000), new Date(2000))

  live.cacheMaxBytes = await dirBytes(seededTorrent.folder) + 4096
  await engine.housekeeping()
  assert.deepEqual(await fs.readdir(dir), [seededTorrent.infoHash])
  assert.equal(engine.stats().seeded, 1)

  live.cacheMaxBytes = 1
  await engine.housekeeping()
  assert.deepEqual(await holding(dir), [])
  assert.deepEqual([engine.stats().loaded, engine.stats().seeded], [0, 0])
})

test('while seeding, an open stream caps uploads at 128 KiB/s and no stream turns the throttle off', async t => {
  const throttle = t.mock.method(WebTorrent.prototype, 'throttleUpload')
  const { dir, engine } = await setup(t, seedingLive())
  const { infoHash } = await load(engine, dir, 'throttle.bin')
  await engine.housekeeping()
  assert.equal(throttle.mock.calls.at(-1)?.arguments[0], -1)
  const done = engine.openStream(infoHash)
  await engine.housekeeping()
  assert.equal(throttle.mock.calls.at(-1)?.arguments[0], 128 * 1024)
  done()
  await engine.housekeeping()
  assert.equal(throttle.mock.calls.at(-1)?.arguments[0], -1)
})

test('housekeeping evicts the least recently used folders above the cache limit', async t => {
  const { dir, engine } = await setup(t, { ...DEFAULT_LIVE, cacheMaxBytes: 1 })
  const old = path.join(dir, 'b'.repeat(40))
  const newer = path.join(dir, 'c'.repeat(40))
  for (const folder of [old, newer]) {
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'data'), Buffer.alloc(8192, 1))
  }
  await fs.utimes(old, new Date(1000), new Date(1000))
  t.mock.method(console, 'log', () => {})
  await engine.housekeeping()
  assert.deepEqual(await fs.readdir(dir), [])
  assert.equal(await engine.cacheBytes(), 0)
})

/** Cache folders named after one letter, 8 KiB each, older the earlier they come. */
async function cached (dir: string, ...letters: string[]): Promise<string[]> {
  const folders = []
  for (const [i, letter] of letters.entries()) {
    const folder = path.join(dir, letter.repeat(40))
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'data'), Buffer.alloc(8192, 1))
    await fs.utimes(folder, new Date(1000 * (i + 1)), new Date(1000 * (i + 1)))
    folders.push(folder)
  }
  return folders
}

test('housekeeping deletes the oldest folders until the minimum space is free, however high the cache limit', async t => {
  const live = { ...DEFAULT_LIVE, minFreeBytes: 100_000 }
  const { dir, engine } = await setup(t, live)
  await cached(dir, 'a', 'b', 'c')
  // One folder's worth short of the minimum; a disk of no size has no headroom to add
  const statfs = t.mock.method(fs, 'statfs', () => Promise.resolve({ bsize: 1, blocks: 0, bavail: 100_000 - 8192 }))
  await engine.housekeeping()
  assert.deepEqual((await fs.readdir(dir)).map(n => n[0]).sort(), ['b', 'c'])

  statfs.mock.mockImplementation(() => Promise.resolve({ bsize: 1, blocks: 0, bavail: 100_000 }))
  await engine.housekeeping()
  assert.equal((await fs.readdir(dir)).length, 2)

  // On a real disk it restores a tenth of its size above the minimum: here 1,000 bytes, so one more folder goes
  statfs.mock.mockImplementation(() => Promise.resolve({ bsize: 1, blocks: 10_000, bavail: 100_000 }))
  await engine.housekeeping()
  assert.deepEqual((await fs.readdir(dir)).map(n => n[0]), ['c'])

  statfs.mock.mockImplementation(() => Promise.resolve({ bsize: 1, blocks: 0, bavail: 0 }))
  await engine.housekeeping()
  assert.deepEqual(await fs.readdir(dir), [])
})

test('continuous use keeps moving a folder up the eviction order', async t => {
  const { dir, engine } = await setup(t)
  const [folder] = await cached(dir, 'a')
  const start = Date.now()
  let now = start
  t.mock.method(Date, 'now', () => now)
  for (; now <= start + 600_000; now += 1000) engine.openStream('a'.repeat(40))()
  const age = async (): Promise<number> => (await fs.stat(folder!)).mtimeMs - start
  for (let i = 0; i < 50 && await age() < 540_000; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(await age() >= 540_000, `mtime is ${await age()} ms after the first use`)
})

test('clearing the cache deletes idle and seeding torrents and keeps those being streamed', async t => {
  const { dir, engine } = await setup(t, seedingLive())
  const streamed = await load(engine, dir, 'watching.bin')
  const idle = await load(engine, dir, 'seeding.bin')
  await cached(dir, 'a')
  const done = engine.openStream(streamed.infoHash)

  const cleared = await engine.clearCache()
  assert.deepEqual([cleared.removed, cleared.kept, cleared.failed], [2, 1, 0])
  assert.ok(cleared.bytes >= 8192)
  assert.deepEqual(await holding(dir), [streamed.infoHash])
  assert.equal(engine.status(idle.infoHash).loaded, false)
  assert.equal(engine.status(streamed.infoHash).loaded, true)

  done()
  assert.equal((await engine.clearCache()).removed, 1)
  assert.deepEqual(await holding(dir), [])
  assert.deepEqual(await engine.clearCache(), { removed: 0, bytes: 0, kept: 0, failed: 0 })
})

test('a torrent used in the last two minutes keeps its data, with no stream open', async t => {
  const live = { ...seedingLive(), minFreeBytes: Number.MAX_SAFE_INTEGER }
  const { dir, engine } = await setup(t, live, { recentUseMs: 120_000 })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { infoHash } = await load(engine, dir, 'paused.bin')
  now += 110_000
  engine.status(infoHash, { idx: 0 }) // a paused player's poll
  now += 110_000

  assert.deepEqual(await engine.clearCache(), { removed: 0, bytes: 0, kept: 1, failed: 0 })
  await engine.housekeeping()
  assert.deepEqual(await holding(dir), [infoHash])
  assert.equal(engine.status(infoHash).loaded, true)

  now += 20_000
  assert.equal((await engine.clearCache()).removed, 1)
  assert.equal(engine.status(infoHash).loaded, false)
})

test('deleting data keeps the saved metadata, so the torrent stays listed in its place and reopens', async t => {
  const { dir, engine } = await setup(t)
  const first = await load(engine, dir, 'first.bin')
  const second = await load(engine, dir, 'second.bin')
  for (const [i, torrent] of [first, second].entries()) {
    const meta = path.join(torrent.folder, 'meta.torrent')
    for (let n = 0; n < 50 && !(await fs.stat(meta).catch(() => null)); n++) await new Promise(resolve => setTimeout(resolve, 10))
    await fs.utimes(torrent.folder, new Date(1000 * (i + 1)), new Date(1000 * (i + 1)))
  }
  await engine.clearCache()
  assert.deepEqual(await fs.readdir(first.folder), ['meta.torrent'])
  assert.equal((await fs.stat(first.folder)).mtimeMs, 1000)
  assert.deepEqual((await engine.recent()).map(r => r.onDisk), [0, 0])
  // No peers and no .torrent from the caller: the saved metadata is enough
  assert.equal((await engine.get(first.infoHash)).name, 'first.bin')
})

test('a torrent opened while its data is being deleted loads after the deletion', async t => {
  const { dir, engine } = await setup(t)
  const { folder, infoHash } = await load(engine, dir, 'reopened.bin')
  for (let n = 0; n < 50 && !(await fs.stat(path.join(folder, 'meta.torrent')).catch(() => null)); n++) await new Promise(resolve => setTimeout(resolve, 10))
  const rm = fs.rm
  let release = (): void => {}
  let started = (): void => {}
  const deleting = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const mocked = t.mock.method(fs, 'rm', async (...args: Parameters<typeof rm>) => {
    started()
    await gate
    return rm(...args)
  })

  const clearing = engine.clearCache()
  await deleting
  let loaded = false
  const opening = engine.get(infoHash).then(() => { loaded = true })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(loaded, false)
  release()
  await Promise.all([clearing, opening])
  mocked.mock.restore()
  const status = engine.status(infoHash, { idx: 0 })
  assert.ok(status.loaded && status.file?.progress === 0, 'the reloaded torrent knows its data is gone')
})

test('a folder that cannot be deleted does not stop the others being deleted', async t => {
  const { dir, engine } = await setup(t, { ...DEFAULT_LIVE, cacheMaxBytes: 1 })
  const [stuck] = await cached(dir, 'a', 'b')
  const rm = fs.rm
  const mocked = t.mock.method(fs, 'rm', async (...args: Parameters<typeof rm>) => {
    if (args[0] === stuck) throw new Error('permission denied')
    return rm(...args)
  })
  assert.deepEqual(await engine.clearCache(), { removed: 1, bytes: 8192, kept: 0, failed: 1 })
  assert.deepEqual(await fs.readdir(dir), [path.basename(stuck!)])
  mocked.mock.restore()
})

test('a shortage of disk space is acted on between housekeeping runs', async t => {
  const { dir, engine } = await setup(t, { ...DEFAULT_LIVE, minFreeBytes: 100_000 }, { housekeepingMs: 3_600_000, diskCheckMs: 10 })
  await cached(dir, 'a')
  t.mock.method(fs, 'statfs', () => Promise.resolve({ bsize: 1, blocks: 0, bavail: 0 }))
  for (let i = 0; i < 100 && (await fs.readdir(dir)).length; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(await fs.readdir(dir), [])
  await engine.close()
})

test('close() releases the client once, however often it is called', async t => {
  const { engine } = await setup(t)
  const first = engine.close()
  assert.equal(engine.close(), first)
  await first
})

test('status reports what a tagged read waits for, and nothing for data on disk or untagged reads', async t => {
  const { dir, engine } = await setup(t)
  const { infoHash, length } = await load(engine, dir, 'wait.bin', { partial: true })
  const file = await engine.file(infoHash, 0)
  const waiting = () => engine.status(infoHash, { idx: 0, waitFor: ['tab'], need: PIECE * 2 })
  const controller = new AbortController()
  const read = (tag?: string) => (async () => { for await (const chunk of file.read(0, length - 1, controller.signal, tag)) assert.ok(chunk.length) })().catch(() => {})

  const untagged = read()
  await tick()
  assert.equal(waiting().wait, null)
  const tagged = read('tab')
  for (let i = 0; i < 100 && !waiting().wait; i++) await tick()
  const { wait } = waiting()
  // The first piece is on disk, so the read is waiting from the second one
  assert.deepEqual(wait && { offset: wait.offset, received: wait.received, total: wait.total, nearEnd: wait.nearEnd }, { offset: PIECE, received: 0, total: PIECE * 2, nearEnd: false })
  assert.equal(engine.status(infoHash, { idx: 0, waitFor: ['other'] }).wait, null)
  assert.equal(engine.status(infoHash, { idx: 0 }).wait, undefined)
  controller.abort()
  await Promise.all([untagged, tagged])
  assert.equal(waiting().wait, null)
})

test('a partly downloaded torrent is still partial after being unloaded and loaded again', async t => {
  const { dir, engine } = await setup(t)
  const { infoHash } = await load(engine, dir, 'partial.bin', { partial: true })
  await engine.close()

  const next = createTorrentEngine({ dir, port: 0, dht: false, lsd: false })
  t.after(() => next.close())
  await next.get(infoHash)
  const status = next.status(infoHash, { idx: 0 })
  assert.ok(status.loaded && status.file && status.file.progress < 1)
})

test('unchanged data is not hashed again, even with files of the torrent never downloaded; changed data is', async t => {
  const { dir, engine } = await setup(t)
  const data = Buffer.alloc(3 * PIECE, 'a')
  const hashes = []
  for (let i = 0; i < 6; i++) hashes.push(createHash('sha1').update(data.subarray(0, PIECE)).digest())
  const bytes = toTorrentFile({ info: { name: 'pack', files: [{ path: ['one'], length: data.length }, { path: ['two'], length: data.length }], 'piece length': PIECE, pieces: Buffer.concat(hashes) } })
  const { infoHash } = await parseTorrent(bytes)
  const file = path.join(dir, infoHash, 'pack', 'one')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, data)
  await engine.add(bytes)
  await engine.close()

  /** Loads afresh and reports how much of the first file the engine believes it has. */
  const progress = async (): Promise<number> => {
    const next = createTorrentEngine({ dir, port: 0, dht: false, lsd: false })
    await next.get(infoHash)
    const status = next.status(infoHash, { idx: 0 })
    await next.close()
    assert.ok(status.loaded && status.file)
    return status.file.progress
  }

  // Damage the first piece: only hashing it all would notice
  const { atime, mtime } = await fs.stat(file)
  await fs.writeFile(file, Buffer.concat([Buffer.alloc(PIECE), data.subarray(PIECE)]))
  await fs.utimes(file, atime, mtime)
  assert.equal(await progress(), 1)

  await fs.utimes(file, atime, new Date(mtime.getTime() + 1000))
  assert.ok(await progress() < 1)
})

test('a player read waiting for a missing piece is logged, and ends with an error when the torrent goes away', async t => {
  const events: string[] = []
  const logger: Logger = { child: () => logger, debug () {}, info: event => events.push(event), warn: event => events.push(event), error: event => events.push(event) }
  const { dir, engine } = await setup(t, DEFAULT_LIVE, { logger, stallMs: 10 })
  const { infoHash, length } = await load(engine, dir, 'stalled.bin', { partial: true })
  const file = await engine.file(infoHash, 0)

  const waiting = assert.rejects(collect(file.read(0, length - 1, AbortSignal.timeout(5000), 'tab')), TorrentFailedError)
  while (!events.includes('torrent.read.stalled')) await tick()
  await engine.close()
  await waiting
})

test('audio files have the types <audio> accepts', async t => {
  const { dir, engine } = await setup(t)
  const expected = { 'a.m4b': 'audio/mp4', 'a.m4a': 'audio/mp4', 'a.flac': 'audio/flac', 'a.AAC': 'audio/aac', 'a.wav': 'audio/wav', 'a.opus': 'audio/ogg', 'a.oga': 'audio/ogg', 'a.mp3': 'audio/mpeg' }
  for (const [name, type] of Object.entries(expected)) {
    const data = Buffer.from(name)
    const { bytes, infoHash } = await torrentFor(name, data)
    await fs.mkdir(path.join(dir, infoHash))
    await fs.writeFile(path.join(dir, infoHash, name), data)
    await engine.add(bytes)
    assert.equal((await engine.file(infoHash, 0)).type, type, name)
  }
})
