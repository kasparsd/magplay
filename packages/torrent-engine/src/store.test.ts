import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import parseTorrent, { toTorrentFile } from 'parse-torrent'
import { listCached } from './store.ts'

/** A cache folder holding the metadata of a one-file torrent called `name`. */
async function cache (name: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-store-'))
  const meta = toTorrentFile({ info: { name, length: 200 * 1024 ** 2, 'piece length': 16384, pieces: Buffer.alloc(20 * 12800) } })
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

test('a saved file list without video overrides the title estimate', async () => {
  const dir = await cache('Movie.2020.1080p.x264.AAC.txt')
  const [item] = await listCached(dir, 10, () => 0)
  assert.equal(item?.warning, 'Download only · no video files')
  assert.equal(item?.playbackEffort, null)
  await fs.rm(dir, { recursive: true })
})
