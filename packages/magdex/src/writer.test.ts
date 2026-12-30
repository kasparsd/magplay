import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Torrent } from './types.ts'
import { createWriter } from './writer.ts'

const torrent = (n: number): Torrent => ({ hash: n.toString(16).padStart(40, '0'), name: `t${n}`, size: 1, files: 1, category: 8000, swarm: null, added: 1, checked: 0, contents: null, hashV2: null })
const counts = { hash: 'a'.repeat(40), swarm: { seeders: 1, leechers: 0 } }

function fakeIndex () {
  const calls: string[] = []
  return {
    calls,
    insert: (batch: Torrent[]) => { calls.push(`insert ${batch.length}`); return Promise.resolve(batch.length) },
    updateCounts: (batch: unknown[]) => { calls.push(`counts ${batch.length}`); return Promise.resolve() },
  }
}

test('a full batch is written at once, the rest on close', async () => {
  const index = fakeIndex()
  const writer = createWriter(index, 60_000)
  for (let n = 0; n < 501; n++) await writer.add(torrent(n))
  assert.deepEqual(index.calls, ['insert 500'])
  await writer.add(counts)
  await writer.close()
  assert.deepEqual(index.calls, ['insert 500', 'insert 1', 'counts 1'])
})

test('a batch can be larger, but not in megabytes of text', async () => {
  const index = fakeIndex()
  const writer = createWriter(index, 60_000, 2000)
  for (let n = 0; n < 2001; n++) await writer.add(torrent(n))
  assert.deepEqual(index.calls, ['insert 2000'])
  await writer.add({ ...torrent(1), paths: ['x'.repeat(5e6), 'y'.repeat(4e6)] })
  assert.deepEqual(index.calls, ['insert 2000', 'insert 2'])
  await writer.add(torrent(2))
  assert.equal(index.calls.length, 2)
  await writer.close()
})

test('says how many torrents were new to the index, also after the last write', async () => {
  const index = { ...fakeIndex(), insert: (batch: Torrent[]) => Promise.resolve(batch.length - 1) }
  const writer = createWriter(index, 60_000, 3)
  for (let n = 0; n < 5; n++) await writer.add(torrent(n))
  assert.equal(writer.added(), 2)
  await writer.close()
  assert.equal(writer.added(), 3)
})

test('a small batch is written after the interval', async () => {
  const index = fakeIndex()
  const writer = createWriter(index, 5)
  await writer.add(torrent(1))
  assert.deepEqual(index.calls, [])
  await sleep(50)
  assert.deepEqual(index.calls, ['insert 1'])
  await writer.close()
})

test('a shorter interval writes what waits, and applies from then on', async () => {
  const index = fakeIndex()
  const writer = createWriter(index, 60_000)
  await writer.add(torrent(1))
  writer.setInterval(5)
  await sleep(0)
  assert.deepEqual(index.calls, ['insert 1'])
  await writer.add(torrent(2))
  await sleep(50)
  assert.deepEqual(index.calls, ['insert 1', 'insert 1'])
  await writer.close()
})

test('a torrent counted twice is written once, and known to be counted until then', async () => {
  const index = fakeIndex()
  const writer = createWriter(index, 60_000)
  await writer.add(counts)
  await writer.add({ ...counts, swarm: { seeders: 2, leechers: 0 } })
  assert.equal(writer.hasCount(counts.hash), true)
  await writer.close()
  assert.equal(writer.hasCount(counts.hash), false)
  assert.deepEqual(index.calls, ['counts 1'])
})

test('a failed write is reported', async () => {
  const writer = createWriter({ ...fakeIndex(), insert: () => Promise.reject(new Error('disk full')) }, 5)
  await writer.add(torrent(1))
  await assert.rejects(writer.failed, /disk full/)
  await assert.rejects(writer.close(), /disk full/)
})
