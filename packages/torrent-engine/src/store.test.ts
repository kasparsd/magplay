import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import parseTorrent, { toTorrentFile } from 'parse-torrent'
import { dirBytes, evict, listCached } from './store.ts'

/** A cache folder holding the metadata of a torrent called `name`: one file, or the named files. */
async function cache (name: string, files?: string[]): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-store-'))
  const size = 200 * 1024 ** 2
  const content = files ? { files: files.map(file => ({ length: size, path: file.split('/') })) } : { length: size }
  const meta = toTorrentFile({ info: { name, ...content, 'piece length': 16384, pieces: Buffer.alloc(20 * 12800 * (files?.length ?? 1)) } })
  const { infoHash } = await parseTorrent(meta)
  await fs.mkdir(path.join(dir, infoHash))
  await fs.writeFile(path.join(dir, infoHash, 'meta.torrent'), meta)
  return dir
}

test('recent torrents carry the same playability labels as search results', async () => {
  const dir = await cache('Movie.2020.1080p.WEB-DL.x264.AAC.mkv')
  const [item] = await listCached(dir, 10, () => 0)
  assert.deepEqual(item?.badges, ['1080p', 'H.264', 'AAC', 'WEB-DL'])
  assert.equal(item?.playbackEffort, 'direct')
  assert.equal(item?.likelyDirect, true)
  await fs.rm(dir, { recursive: true })
})

test('a saved file list without video or audio overrides the title estimate', async () => {
  const dir = await cache('Movie.2020.1080p.x264.AAC.txt')
  const [item] = await listCached(dir, 10, () => 0)
  assert.equal(item?.warning, 'Download only · no video or audio files')
  assert.equal(item?.playbackEffort, null)
  await fs.rm(dir, { recursive: true })
})

test('a torrent lists its videos to play, or its audio when it has none', async () => {
  for (const [files, expected] of [
    [['02.mp3', '01.mp3', 'cover.jpg'], [['01.mp3', true], ['02.mp3', true]]],
    [['theme.mp3', 'film.mkv'], [['film.mkv', false]]],
  ] as const) {
    const dir = await cache('Torrent', [...files])
    const [item] = await listCached(dir, 10, () => 0)
    assert.deepEqual(item?.playable.map(f => [f.name, f.isAudio]), expected)
    assert.equal(item?.warning, null)
    await fs.rm(dir, { recursive: true })
  }
})

test('a torrent larger than the cache limit is kept while it is the newest, without taking from the others', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-store-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  for (const [name, bytes, mtime] of [['older', 64, 1000], ['small', 64, 2000], ['large', 1024, 3000]] as const) {
    const folder = path.join(dir, name)
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'data'), Buffer.alloc(bytes * 1024, 1))
    await fs.utimes(folder, new Date(mtime), new Date(mtime))
  }
  const reported: string[] = []
  const policy = { inUse: () => false, keepOversizedFrom: 0, onOversized: (name: string) => reported.push(name) }

  // Room for one of the small folders besides the large one
  const small = await dirBytes(path.join(dir, 'small'))
  await evict(dir, { maxBytes: small }, policy)
  assert.deepEqual((await fs.readdir(dir)).sort(), ['large', 'small'])
  assert.deepEqual(reported, ['large'])

  // Once something else is newer, the large one goes like any other
  await fs.utimes(path.join(dir, 'small'), new Date(4000), new Date(4000))
  await evict(dir, { maxBytes: small }, policy)
  assert.deepEqual(await fs.readdir(dir), ['small'])
})
