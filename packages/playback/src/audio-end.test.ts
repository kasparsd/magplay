import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { id3v1Tags, mp3End, mp3Head, oggLastGranule, oggStream } from './audio-end.ts'
import { createMediaTools } from './media.ts'
import { incomplete, picture, probe } from './probe.ts'

// 4 to 8 seconds of ffmpeg's sine and noise; the expected lengths are what ffmpeg decodes from them
const fixture = (name: string): string => path.join(import.meta.dirname, '../test-fixtures', name)
const load = (name: string): Promise<Buffer> => fs.readFile(fixture(name))

async function probeBytes (t: TestContext, name: string, data: Uint8Array) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-audio-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, name)
  await fs.writeFile(file, data)
  return probe(file, name)
}

const near = (actual: number | null, expected: number): void => {
  assert.ok(actual !== null && Math.abs(actual - expected) < 0.06, `${actual} is not about ${expected}`)
}

test('MP3: a stated frame count, else one bitrate throughout the first frames, else no duration', async t => {
  near((await probe(fixture('cbr-noheader.mp3'), 'x.mp3')).duration, 4.075)
  near((await probe(fixture('vbr-xing.mp3'), 'x.mp3')).duration, 8.024)
  assert.equal((await probe(fixture('vbr-noheader.mp3'), 'x.mp3')).duration, null)

  const cbr = await load('cbr-noheader.mp3')
  // Neither tag at the end is audio
  const ape = Buffer.alloc(3000)
  ape.write('APETAGEX', 3000 - 32)
  ape.writeUInt32LE(3000, 3000 - 20)
  const id3 = Buffer.alloc(128)
  id3.write('TAG')
  near((await probeBytes(t, 'x.mp3', Buffer.concat([cbr, ape, id3]))).duration, 4.075)

  // A VBRI frame (Fraunhofer's encoder) states the count: 1000 frames of 576 samples at 22.05 kHz
  const vbri = Buffer.alloc(cbr.readUInt8(2) & 2 ? 79 : 78)
  cbr.copy(vbri, 0, 0, 4)
  vbri.write('VBRI', 36)
  vbri.writeUInt16BE(1, 40)
  vbri.writeUInt32BE(1000, 50)
  near((await probeBytes(t, 'x.mp3', Buffer.concat([vbri, cbr]))).duration, 1000 * 576 / 22050)

  // An APE tag claiming more than the file holds
  ape.writeUInt32LE(0xffffff, 3000 - 20)
  assert.equal((await probeBytes(t, 'x.mp3', Buffer.concat([cbr, ape]))).duration, null)
})

test('MP3: ID3v1 tags are still read when there is no ID3v2', async t => {
  const id3 = Buffer.alloc(128)
  id3.write('TAG')
  id3.write('Old Rip', 3)
  id3.write('Somebody  ', 33)
  id3[126] = 7
  const info = await probeBytes(t, 'x.mp3', Buffer.concat([await load('cbr-noheader.mp3'), id3]))
  assert.deepEqual(info.tags, { title: 'Old Rip', artist: 'Somebody', album: null, albumArtist: null, track: 7, picture: false })
  near(info.duration, 4.075)
})

test('Ogg: the length from the last page, without Opus pre-skip; null when the stream does not end', async t => {
  near((await probe(fixture('long.opus'), 'x.opus')).duration, 4)
  near((await probe(fixture('long.ogg'), 'x.ogg')).duration, 4)

  for (const name of ['long.opus', 'long.ogg']) {
    const data = await load(name)
    assert.equal((await probeBytes(t, name, data.subarray(0, data.length - 10))).duration, null, 'cut inside the last page')
    assert.equal((await probeBytes(t, name, data.subarray(0, data.lastIndexOf('OggS')))).duration, null, 'cut before it')
    near((await probeBytes(t, name, Buffer.concat([data, Buffer.alloc(500, 'junk')]))).duration, 4)
  }
  // A second file chained on: neither length is the whole file's
  const chained = Buffer.concat([await load('long.opus'), await load('long.ogg')])
  assert.equal((await probeBytes(t, 'x.opus', chained)).duration, null)
})

test('raw AAC has no duration', async () => {
  assert.equal((await probe(fixture('tone.aac'), 'x.aac')).duration, null)
})

test('junk in place of headers is null, not an error or a long walk', async () => {
  const sources: Uint8Array[] = [Buffer.alloc(0), Buffer.alloc(3), Buffer.alloc(70_000), Buffer.alloc(70_000, 0xff),
    Buffer.from('OggS\0\x02'.repeat(12_000)), Buffer.from('TAGAPETAGEX'.repeat(20)), Buffer.from('Xing VBRI '.repeat(20))]
  const stream = { serial: 1, serials: new Set([1]), rate: 48000, preSkip: 0 }
  // Every prefix of real files, and each with a byte damaged
  for (const name of ['vbr-xing.mp3', 'long.opus']) {
    const data = await load(name)
    for (let i = 0; i < 400; i++) {
      sources.push(data.subarray(0, i))
      const damaged = Buffer.from(data.subarray(0, 500))
      damaged[i] = 0xff
      sources.push(damaged)
    }
  }
  for (const data of sources) {
    mp3Head(data, 0, data.length)
    mp3End(data, data.length)
    id3v1Tags(data)
    oggStream(data)
    oggLastGranule(data, stream)
  }
  assert.equal(mp3Head(Buffer.alloc(70_000, 0xff), 0, 70_000), null)
  assert.equal(oggStream(Buffer.from('OggS\0\x02'.repeat(12_000))), null)
})

/** A file served like /raw, whose last bytes never arrive while `stuck`. */
async function serve (t: TestContext, data: Buffer) {
  const state = { stuck: false, ranges: [] as Array<[number, number]>, url: '' }
  const server = http.createServer((req, res) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')!
    const start = Number(range[1])
    const end = Math.min(range[2] ? Number(range[2]) : data.length - 1, data.length - 1)
    state.ranges.push([start, end])
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' })
    // All but the last 100 bytes, which a torrent hasn't got yet
    if (state.stuck && end >= data.length - 100) res.write(data.subarray(start, Math.max(start, data.length - 100)))
    else res.end(data.subarray(start, end + 1))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const address = server.address()
  state.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/raw/x/1`
  return state
}

/** Big enough that the head and the end are apart. */
async function long (name: string): Promise<Buffer> {
  const data = await load(name)
  if (name.endsWith('.mp3')) return Buffer.concat(Array<Buffer>(40).fill(data))
  return Buffer.concat([data.subarray(0, data.lastIndexOf('OggS')), Buffer.alloc(300_000), data.subarray(data.lastIndexOf('OggS'))])
}

test('an end that does not arrive is given up on once per start, and tried again later', async t => {
  for (const name of ['cbr-noheader.mp3', 'long.opus']) {
    const server = await serve(t, await long(name))
    server.stuck = true
    const started = performance.now()
    const info = await probe(server.url, name, { tailTimeoutMs: 200 })
    assert.ok(performance.now() - started < 1500)
    assert.equal(info.duration, null)
    assert.equal(info.audio.length, 1)
    assert.equal(info.tags, undefined)
    assert.ok(incomplete.has(info))
  }

  const server = await serve(t, await long('long.opus'))
  server.stuck = true
  const tools = createMediaTools({ live: () => ({ ffmpegPath: 'ffmpeg', maxProbes: 1, maxSubtitleJobs: 1 }) })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const without = await tools.probe(server.url, 'x.opus')
  assert.equal(without.duration, null)
  server.stuck = false
  assert.equal(await tools.probe(server.url, 'x.opus'), without, 'starting right after the probe does not wait again')
  t.mock.timers.tick(15_000)
  const info = await tools.probe(server.url, 'x.opus')
  near(info.duration, 4)
  assert.ok(!incomplete.has(info))
  assert.equal(await tools.probe(server.url, 'x.opus'), info)
})

test('the overall timeout still holds while the end is awaited', async t => {
  const server = await serve(t, await long('long.opus'))
  server.stuck = true
  await assert.rejects(probe(server.url, 'x.opus', { timeoutMs: 200 }), /timed out/)
})

test('the end of an MP3 is not asked for when the headers answer it', async t => {
  const tagged = await load('vbr-xing.mp3')
  const server = await serve(t, Buffer.concat([tagged, Buffer.alloc(3 * 1024 ** 2)]))
  server.stuck = true
  const info = await probe(server.url, 'x.mp3')
  near(info.duration, 8.024)
  assert.ok(!incomplete.has(info))

  // Without ID3v2 there is no picture to look for at the end
  const bare = await serve(t, await long('cbr-noheader.mp3'))
  bare.stuck = true
  assert.equal(await picture(bare.url, { timeoutMs: 1000 }), null)
})
