import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fetchInfo, parseInfo } from './metadata.ts'
import { fakePeer, sampleInfo, sha1 } from './crawler-test-helpers.ts'
import type { Behaviour } from './crawler-test-helpers.ts'

const EXCHANGE = 500

async function fetchFrom (t: TestContext, behaviour: Behaviour, signal = new AbortController().signal) {
  const { port } = await fakePeer(t, behaviour)
  return await fetchInfo({ host: '127.0.0.1', port }, sha1(sampleInfo()), signal, { connectMs: 500, exchangeMs: EXCHANGE })
}

const expected = { name: 'Sample', files: [{ path: 'dir/a.mkv', size: 5 }, { path: 'b.srt', size: 7 }] }

test('fetches and parses', async t => {
  assert.deepEqual(await fetchFrom(t, 'good'), expected)
})

test('accumulates small chunks', async t => {
  assert.deepEqual(await fetchFrom(t, 'trickle'), expected)
})

test('rejects wrong data and an oversized metadata_size', async t => {
  assert.equal(await fetchFrom(t, 'wrong-data'), undefined)
  const started = performance.now()
  assert.equal(await fetchFrom(t, 'oversized'), undefined)
  assert.ok(performance.now() - started < EXCHANGE)
})

test('gives up on a stalled peer', async t => {
  const started = performance.now()
  assert.equal(await fetchFrom(t, 'stall'), undefined)
  assert.ok(performance.now() - started < EXCHANGE * 3)
})

test('an abort ends the fetch', async t => {
  const abort = new AbortController()
  setTimeout(() => abort.abort(), 50)
  const started = performance.now()
  assert.equal(await fetchFrom(t, 'stall', abort.signal), undefined)
  assert.ok(performance.now() - started < EXCHANGE)
  assert.equal(await fetchFrom(t, 'good', abort.signal), undefined)
})

test('a refused connection is just a failure', async () => {
  assert.equal(await fetchInfo({ host: '127.0.0.1', port: 1 }, sha1(sampleInfo()), new AbortController().signal), undefined)
})

test('parses a single file and prefers UTF-8', () => {
  const data = Buffer.from('d6:lengthi3e4:name1:\xff10:name.utf-83:\xc5\xa1ie', 'latin1')
  assert.deepEqual(parseInfo(data), { name: '\u0161i', files: [{ path: '\u0161i', size: 3 }] })
  assert.equal(parseInfo(Buffer.from('d6:lengthi3e4:name1:\xffe', 'latin1'))!.name, '\ufffd')
})

test('rejects bad info', () => {
  const huge = 'd6:lengthi9007199254740991e4:pathl1:aee'
  for (const data of [
    `d5:filesl${huge}${huge}e4:name1:ne`,
    'd6:lengthi-1e4:name1:ne',
    'd9:file treede4:name1:ne',
    'd6:lengthi1e4:name0:e',
    'd5:filesle4:name1:ne',
    'd5:filesi1e4:name1:ne',
    'd5:filesld6:lengthi1e4:pathli1eeee4:name1:ne',
    'le',
  ]) assert.equal(parseInfo(Buffer.from(data)), undefined, data)
})

test('a torrent with too many files is skipped', () => {
  const info = (count: number): Buffer => Buffer.from(`d5:filesl${'d6:lengthi1e4:pathl1:aee'.repeat(count)}e4:name4:teste`)
  assert.equal(parseInfo(info(20_000))?.files.length, 20_000)
  assert.equal(parseInfo(info(20_001)), undefined)
})
