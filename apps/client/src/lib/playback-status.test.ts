import { test } from 'node:test'
import assert from 'node:assert/strict'
import { explainPlayback } from './playback-status.ts'
import type { PlaybackSignals } from './playback-status.ts'
import type { PeerStats, ReadWait, SessionStats, TorrentStatus } from '@magplay/api-contract'

const session = (over: Partial<SessionStats> = {}): SessionStats => ({
  id: 's',
  mode: 'transcode',
  speed: 0.5,
  fps: 12,
  cpu: null,
  produced: 20,
  readyUntil: 0,
  ready: [],
  growing: false,
  running: true,
  paused: false,
  failed: false,
  error: null,
  ...over,
})
const status = (over: Partial<Extract<TorrentStatus, { loaded: true }>> = {}): TorrentStatus => ({
  loaded: true,
  preparation: null,
  session: session(),
  activeStreams: 1,
  downloadSpeed: 0,
  uploadSpeed: 0,
  downloaded: 100,
  length: 100,
  progress: 1,
  files: [{ idx: 0, progress: 1 }],
  peers: [],
  file: { idx: 0, progress: 1, ranges: [[0, 1]] },
  ...over,
})
const signals = (over: Partial<PlaybackSignals> = {}): PlaybackSignals => ({
  phase: 'buffering',
  decision: { mode: 'transcode', reason: 'MPEG4 → H.264', duration: 90, url: '/hls/s/index.m3u8', session: 's', growing: false, subtitles: [] },
  status: status(),
  statusAge: 0,
  waitingMs: 9000,
  buffer: 0,
  position: 0,
  rate: 1,
  slowSamples: 3,
  problem: null,
  ...over,
})

const peer: PeerStats = { address: null, client: null, downloadSpeed: 1000, uploadSpeed: 0, downloaded: 0, uploaded: 0, share: 0.5, choking: false }
const wait = (over: Partial<ReadWait> = {}): ReadWait => ({ offset: 5_000_000, forMs: 2000, received: 4_200_000, total: 12_000_000, nearEnd: false, ...over })
const partial = (over: Partial<Extract<TorrentStatus, { loaded: true }>> = {}): TorrentStatus =>
  status({ peers: [peer, peer], downloadSpeed: 400_000, file: { idx: 0, progress: 0.14, ranges: [] }, wait: wait(), session: session({ speed: null }), ...over })
// 99 MB over 90 s: playback needs 1.1 MB/s
const sized = { fileSize: 99_000_000, duration: 90 }
const direct = { mode: 'direct' as const, reason: 'Supported', duration: 90, url: '/raw' }
const values = (model: ReturnType<typeof explainPlayback>) => model!.steps.map(step => [step.id, step.value, step.state])

test('a blocked read compares the download with what the video needs, and measures the stretch it waits for', () => {
  const model = explainPlayback(signals({ ...sized, slowSamples: 0, status: partial() }))!
  assert.equal(model.key, 'download-slow')
  assert.equal(model.evidence, '400 KB/s from 2 peers · this video needs about 1.1 MB/s on average')
  assert.deepEqual(model.progress, { value: 0.35, label: 'Next 12 MB needed: 35% received' })
  assert.deepEqual(values(model), [['download', '0.4× real time', 'slow'], ['convert', 'waits for data', ''], ['browser', '0 s ready', '']])
  assert.deepEqual(model.actions, ['release'])
})

test('a fast download that is blocked says what is being fetched, not that it is too slow', () => {
  const model = explainPlayback(signals({ ...sized, position: 57, status: partial({ downloadSpeed: 10_300_000 }), download: 10_300_000 }))!
  assert.equal(model.key, 'download')
  assert.equal(model.title, 'Downloading from 0:57')
  assert.match(model.evidence, /about 9× what this video needs/)
  assert.deepEqual(values(model)[0], ['download', 'fetching 0:57', 'slow'])
  // Without a duration there is nothing to compare with
  const unknown = explainPlayback(signals({ decision: null, status: partial({ session: null }) }))!
  assert.equal(unknown.title, 'Waiting for the download')
  assert.equal(unknown.evidence, '400 KB/s from 2 peers')
  assert.deepEqual(values(unknown), [['download', 'fetching', 'slow'], ['browser', 'not started', '']])
  // The median of recent readings decides, not one quiet poll
  assert.equal(explainPlayback(signals({ ...sized, status: partial({ downloadSpeed: 0, wait: wait({ forMs: 9000 }) }), download: 2_000_000 }))?.key, 'download')
})

test('no peers, silent peers and a missing end of the file are told apart', () => {
  const none = explainPlayback(signals({ ...sized, status: partial({ peers: [] }) }))!
  assert.equal(none.key, 'peers')
  assert.equal(none.progress, null)
  assert.deepEqual(values(none)[0], ['download', 'no peers', 'bad'])
  assert.doesNotMatch(none.evidence, /dead/)
  const silent = explainPlayback(signals({ ...sized, status: partial({ downloadSpeed: 0, wait: wait({ forMs: 6000 }) }) }))!
  assert.equal(silent.key, 'silent')
  const tail = explainPlayback(signals({ ...sized, status: partial({ wait: wait({ nearEnd: true }) }) }))!
  assert.equal(tail.key, 'tail')
  assert.deepEqual(tail.actions, ['external', 'release'])
  assert.match(tail.evidence, /video index at the end/)
  // Near the end of the video, the end of the file is simply what comes next
  assert.equal(explainPlayback(signals({ ...sized, position: 85, status: partial({ wait: wait({ nearEnd: true }) }) }))?.key, 'download-slow')
})

test('an incomplete file alone never makes the download the delay', () => {
  // Video is ready on the server and the browser hasn't received it
  const undelivered = explainPlayback(signals({ status: partial({ session: session({ readyUntil: 42, speed: 1.2 }), wait: wait() }) }))!
  assert.equal(undelivered.key, 'browser')
  assert.equal(undelivered.evidence, '42 s of video is ready on the server.')
  assert.deepEqual(values(undelivered), [['download', '400 KB/s', 'ok'], ['convert', '42 s ahead', 'ok'], ['browser', '0 s ready', 'slow']])
  // No read is blocked, so conversion is what hasn't produced anything yet
  assert.equal(explainPlayback(signals({ slowSamples: 0, status: partial({ wait: null }) }))?.key, 'conversion')
  assert.equal(explainPlayback(signals({ decision: direct, status: partial({ wait: null, session: null }) }))?.key, 'waiting')
  // A read that has just started waiting, or one running ahead of a buffered browser, says nothing yet
  assert.equal(explainPlayback(signals({ slowSamples: 0, status: partial({ wait: wait({ forMs: 200 }) }) }))?.key, 'conversion')
  assert.equal(explainPlayback(signals({ decision: direct, buffer: 8, status: partial({ session: null }) }))?.key, 'waiting')
})

test('direct playback has no conversion step', () => {
  const model = explainPlayback(signals({ ...sized, decision: direct, status: partial({ session: null }) }))!
  assert.deepEqual(model.steps.map(step => step.id), ['download', 'browser'])
  const cached = explainPlayback(signals({ decision: direct, status: status({ session: null }) }))!
  assert.equal(cached.key, 'browser')
  assert.deepEqual(values(cached), [['download', 'file complete', 'ok'], ['browser', '0 s ready', 'slow']])
})

test('sustained insufficient output is named with the measured speed', () => {
  const model = explainPlayback(signals())!
  assert.equal(model.key, 'slow')
  assert.equal(model.evidence, 'The server converts 0.5 s of video per second')
  assert.deepEqual(model.actions, ['external', 'release'])
  assert.deepEqual(values(model)[1], ['convert', '0.5× real time', 'slow'])
  // No claim about CPU, which this evidence does not establish
  assert.doesNotMatch(`${model.title} ${model.evidence}`, /CPU/)
  assert.match(explainPlayback(signals({ rate: 2 }))!.evidence, /playback needs 2/)
  assert.equal(explainPlayback(signals({ slowSamples: 2 }))?.key, 'conversion')
  assert.equal(explainPlayback(signals({ status: status({ session: session({ speed: null }) }) }))?.key, 'conversion')
  assert.equal(explainPlayback(signals({ status: status({ session: session({ paused: true }) }) }))?.key, 'conversion')
})

test('published segments, not ffmpeg timestamps, distinguish conversion and browser buffering', () => {
  assert.equal(explainPlayback(signals({ slowSamples: 0, status: status({ session: session({ produced: 50, readyUntil: 0 }) }) }))?.key, 'conversion')
  assert.equal(explainPlayback(signals({ status: status({ session: session({ readyUntil: 24 }) }) }))?.key, 'browser')
  // Position and readyUntil are both on the file's timeline
  assert.equal(explainPlayback(signals({ position: 25, status: status({ session: session({ readyUntil: 24 }) }) }))?.key, 'slow')
})

test('a seek past a growing playlist shows how far conversion has to go', () => {
  const model = explainPlayback(signals({ slowSamples: 0, deferredSeek: 80, status: status({ session: session({ produced: 20, growing: true }) }) }))!
  assert.equal(model.key, 'growing')
  assert.equal(model.title, 'Converting up to 1:20')
  assert.deepEqual(model.progress, { value: 0.25, label: '0:20 of 1:20 converted' })
})

test('browser remux waits on the browser, unless its read of the file is blocked', () => {
  const decision = { mode: 'browser-remux' as const, reason: 'Audio', duration: 90, url: '/raw', audio: 0 }
  const model = explainPlayback(signals({ decision, status: status({ session: null }), remux: { ahead: 0, speed: 3, done: false } }))!
  assert.equal(model.key, 'repackaging')
  assert.equal(model.steps.find(step => step.state === 'slow')?.id, 'convert')
  assert.equal(explainPlayback(signals({ ...sized, decision, status: partial({ session: null }) }))?.steps.find(step => step.state === 'slow')?.id, 'download')
})

test('capacity is relative to playback rate and only warns with a small remaining buffer', () => {
  const faster = status({ session: session({ speed: 1.5, readyUntil: 5 }) })
  assert.equal(explainPlayback(signals({ phase: 'playing', status: faster, rate: 1 })), null)
  const warning = explainPlayback(signals({ phase: 'playing', status: faster, rate: 2 }))!
  assert.equal(warning.kind, 'warning')
  assert.deepEqual(warning.steps, [])
  assert.equal(explainPlayback(signals({ phase: 'playing', buffer: 45 })), null)
  assert.equal(explainPlayback(signals({ phase: 'playing', status: status({ session: session({ readyUntil: 120 }) }) })), null)
  assert.equal(explainPlayback(signals({ phase: 'playing', status: status({ session: session({ running: false }) }) })), null)
})

test('starting up claims nothing about steps that have not been chosen or checked', () => {
  assert.equal(explainPlayback(signals({ waitingMs: 500 }))?.key, 'brief')
  assert.equal(explainPlayback(signals({ decision: null, status: { loaded: false, session: null, preparation: 'loading-file' } }))?.key, 'file')
  assert.equal(explainPlayback(signals({ decision: null, status: status({ preparation: 'loading-file', file: { idx: 0, progress: 0, ranges: [] } }) }))?.key, 'file')
  const probing = explainPlayback(signals({ decision: null, status: status({ preparation: 'probing', session: null }) }))!
  assert.equal(probing.key, 'probe')
  assert.equal(probing.progress, null)
  const blocked = explainPlayback(signals({ decision: null, status: partial({ preparation: 'probing', session: null }) }))!
  assert.equal(blocked.key, 'probe')
  assert.equal(blocked.progress?.value, 0.35)
  const deciding = explainPlayback(signals({ decision: null, status: null }))!
  assert.equal(deciding.key, 'decision')
  assert.deepEqual(deciding.steps.map(step => step.state), ['', ''])
})

test('stale status states no numbers and no cause', () => {
  const model = explainPlayback(signals({ statusAge: 6001 }))!
  assert.equal(model.key, 'unknown')
  assert.deepEqual(model.steps.map(step => step.value), ['unknown', 'unknown', 'unknown'])
  assert.equal(explainPlayback(signals({ statusAge: 6001, phase: 'playing' })), null)
})

test('an old session cannot make a restarted conversion ready or diagnose its failure', () => {
  const model = explainPlayback(signals({ status: status({ session: session({ id: 'old', readyUntil: 240, failed: true }) }) }))!
  assert.notEqual(model.kind, 'error')
  assert.doesNotMatch(JSON.stringify(model.steps), /240/)
})

test('failed and lost sessions are actionable; deliberate pauses and resume prompts are silent', () => {
  assert.equal(explainPlayback(signals({ status: status({ session: null }) }))?.key, 'session-lost')
  const failed = explainPlayback(signals({ status: status({ session: session({ failed: true, error: 'Encoder failed', running: false }) }) }))!
  assert.deepEqual(values(failed)[1], ['convert', 'stopped', 'bad'])
  // The raw error is kept for Details
  assert.deepEqual(failed.facts.at(-1), ['Reported error', 'Encoder failed'])
  assert.equal(explainPlayback(signals({ phase: 'paused' })), null)
  assert.equal(explainPlayback(signals({ phase: 'idle' })), null)
  assert.deepEqual(explainPlayback(signals({ phase: 'blocked' }))?.steps, [])
  const request = explainPlayback(signals({ phase: 'error', problem: { title: 'Cannot play', description: 'Unsupported', actions: ['external'] } }))!
  assert.equal(request.evidence, 'Unsupported')
  assert.deepEqual(request.steps, [])
})
