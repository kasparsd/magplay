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
const progress = (model: ReturnType<typeof explainPlayback>) => model!.steps.find(step => step.progress)?.progress ?? null

test('a blocked read compares the download with what the video needs, and measures the stretch it waits for', () => {
  const model = explainPlayback(signals({ ...sized, slowSamples: 0, status: partial() }))!
  assert.equal(model.key, 'download-slow')
  assert.equal(model.evidence, '400 KB/s · 2 peers · needs 1.1 MB/s')
  assert.equal(model.wait, 'download')
  assert.deepEqual(progress(model), { value: 0.35, label: 'Next 12 MB needed: 35% received' })
  assert.deepEqual(values(model), [['download', '35% received', 'slow'], ['convert', 'waits for data', ''], ['browser', '0 s ready', '']])
  assert.deepEqual(model.facts.find(([name]) => name === 'Waiting for'), ['Waiting for', 'the next 12 MB of the file'])
  assert.deepEqual(model.actions, ['release'])
})

test('a fast download that is blocked says what is being fetched, not that it is too slow', () => {
  const model = explainPlayback(signals({ ...sized, position: 57, status: partial({ downloadSpeed: 10_300_000 }), download: 10_300_000 }))!
  assert.equal(model.key, 'download')
  assert.equal(model.title, 'Downloading from 0:57')
  assert.equal(model.evidence, '10.3 MB/s · 2 peers · needs 1.1 MB/s')
  // Waited on, with nothing wrong
  assert.deepEqual(values(model)[0], ['download', '35% received', 'work'])
  // Without a duration there is nothing to compare with
  const unknown = explainPlayback(signals({ decision: null, status: partial({ session: null }) }))!
  assert.equal(unknown.title, 'Waiting for the download')
  assert.equal(unknown.evidence, '400 KB/s · 2 peers')
  assert.deepEqual(values(unknown), [['download', '35% received', 'work'], ['convert', 'not started', ''], ['browser', 'not started', '']])
  // The median of recent readings decides, not one quiet poll
  assert.equal(explainPlayback(signals({ ...sized, status: partial({ downloadSpeed: 0, wait: wait({ forMs: 9000 }) }), download: 2_000_000 }))?.key, 'download')
})

test('no peers, silent peers and a missing end of the file are told apart', () => {
  const none = explainPlayback(signals({ ...sized, status: partial({ peers: [] }) }))!
  assert.equal(none.key, 'peers')
  assert.equal(progress(none), null)
  assert.deepEqual(values(none)[0], ['download', 'no peers', 'bad'])
  assert.doesNotMatch(none.evidence, /dead/)
  const silent = explainPlayback(signals({ ...sized, status: partial({ downloadSpeed: 0, wait: wait({ forMs: 6000 }) }) }))!
  assert.equal(silent.key, 'silent')
  assert.deepEqual(values(silent)[0], ['download', 'no data', 'bad'])
  const tail = explainPlayback(signals({ ...sized, status: partial({ wait: wait({ nearEnd: true }) }) }))!
  assert.equal(tail.key, 'tail')
  assert.deepEqual(tail.actions, ['release'])
  assert.equal(tail.evidence, 'This file keeps its index at the end')
  assert.equal(tail.steps[0]!.state, 'work')
  // Near the end of the video, the end of the file is simply what comes next
  assert.equal(explainPlayback(signals({ ...sized, position: 85, status: partial({ wait: wait({ nearEnd: true }) }) }))?.key, 'download-slow')
})

test('an incomplete file alone never makes the download the delay', () => {
  // Video is ready on the server and the browser hasn't received it
  const undelivered = explainPlayback(signals({ status: partial({ session: session({ readyUntil: 42, speed: 1.2 }), wait: wait() }) }))!
  assert.equal(undelivered.key, 'browser')
  assert.equal(undelivered.evidence, '42 s of video is ready on the server')
  assert.deepEqual(values(undelivered), [['download', '400 KB/s', 'ok'], ['convert', '42 s ahead', 'ok'], ['browser', '0 s ready', 'work']])
  // No read is blocked, so conversion is what hasn't produced anything yet
  assert.equal(explainPlayback(signals({ slowSamples: 0, status: partial({ wait: null }) }))?.key, 'conversion')
  assert.equal(explainPlayback(signals({ decision: direct, status: partial({ wait: null, session: null }) }))?.key, 'waiting')
  // A read that has just started waiting, or one running ahead of a buffered browser, says nothing yet
  assert.equal(explainPlayback(signals({ slowSamples: 0, status: partial({ wait: wait({ forMs: 200 }) }) }))?.key, 'conversion')
  assert.equal(explainPlayback(signals({ decision: direct, buffer: 8, status: partial({ session: null }) }))?.key, 'waiting')
})

test('a connection measured slower than the file needs is named, and only then', () => {
  const decision = { mode: 'remux' as const, reason: 'Container', duration: 90, url: '/hls/s/index.m3u8', session: 's', growing: false, subtitles: [] }
  const ready = session({ readyUntil: 42, speed: 5 })
  const explain = (delivery: number | null, over: Partial<PlaybackSignals> = {}) =>
    explainPlayback(signals({ ...sized, decision, status: { ...status({ session: ready }), delivery }, ...over }))!
  const slow = explain(770_000)
  assert.equal(slow.key, 'link-slow')
  assert.equal(slow.title, 'Connection is too slow')
  assert.equal(slow.evidence, '770 KB/s to this device · needs 1.1 MB/s')
  assert.deepEqual(values(slow)[2], ['browser', '0.7× real time', 'slow'])
  assert.deepEqual(slow.facts.find(([name]) => name === 'Sent to this device'), ['Sent to this device', '770 KB/s'])
  assert.deepEqual(slow.actions, ['release'])

  const fast = explain(3_000_000)
  assert.equal(fast.key, 'browser')
  assert.equal(fast.evidence, '42 s ready · 3.0 MB/s to this device')
  const unknown = explain(null)
  assert.equal(unknown.key, 'browser')
  assert.equal(unknown.evidence, '42 s of video is ready on the server')
  // Nothing to compare with: no duration, or a transcode whose bitrate differs from the file's
  assert.equal(explain(770_000, { duration: 0 }).key, 'browser')
  assert.equal(explain(770_000, { decision: { ...decision, mode: 'transcode' } }).key, 'browser')
  assert.equal(explain(770_000, { waitingMs: 500 }).key, 'brief')
})

test('direct playback keeps the conversion step and says it is not needed', () => {
  const model = explainPlayback(signals({ ...sized, decision: direct, status: partial({ session: null }) }))!
  assert.deepEqual(values(model)[1], ['convert', 'not needed', ''])
  const cached = explainPlayback(signals({ decision: direct, status: status({ session: null }) }))!
  assert.equal(cached.key, 'browser')
  assert.deepEqual(values(cached), [['download', 'file complete', 'ok'], ['convert', 'not needed', ''], ['browser', '0 s ready', 'work']])
})

test('sustained insufficient output is named with the measured speed', () => {
  const model = explainPlayback(signals())!
  assert.equal(model.key, 'slow')
  assert.equal(model.evidence, '0.5 s of video converted per second')
  assert.deepEqual(model.actions, ['release'])
  assert.deepEqual(values(model)[1], ['convert', '0.5× real time', 'slow'])
  // No claim about CPU, which this evidence does not establish
  assert.doesNotMatch(`${model.title} ${model.evidence}`, /CPU/)
  assert.equal(explainPlayback(signals({ rate: 2 }))!.evidence, '0.5 s of video converted per second · needs 2')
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
  assert.deepEqual(progress(model), { value: 0.25, label: '0:20 of 1:20 converted' })
  assert.deepEqual(values(model)[1], ['convert', '25% converted', 'work'])
})

test('browser remux waits on the browser, unless its read of the file is blocked', () => {
  const decision = { mode: 'browser-remux' as const, reason: 'Audio', duration: 90, url: '/raw', audio: 0 }
  const model = explainPlayback(signals({ decision, status: status({ session: null }), remux: { ahead: 0, speed: 3, done: false } }))!
  assert.equal(model.key, 'repackaging')
  assert.deepEqual(model.actions, [], 'a normal start does not offer to turn conversion off')
  const slow = explainPlayback(signals({ decision, status: status({ session: null }), remux: { ahead: 0, speed: 3, done: false }, waitingMs: 12000 }))!
  assert.deepEqual(slow.actions, ['server'])
  assert.equal(model.wait, 'convert')
  assert.equal(explainPlayback(signals({ ...sized, decision, status: partial({ session: null }) }))?.wait, 'download')
})

test('capacity is relative to playback rate and only warns with a small remaining buffer', () => {
  const faster = status({ session: session({ speed: 1.5, readyUntil: 5 }) })
  assert.equal(explainPlayback(signals({ phase: 'playing', status: faster, rate: 1 })), null)
  const warning = explainPlayback(signals({ phase: 'playing', status: faster, rate: 2 }))!
  assert.equal(warning.kind, 'warning')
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
  assert.equal(progress(probing), null)
  const blocked = explainPlayback(signals({ decision: null, status: partial({ preparation: 'probing', session: null }) }))!
  assert.equal(blocked.key, 'probe')
  assert.equal(progress(blocked)?.value, 0.35)
  const deciding = explainPlayback(signals({ decision: null, status: null }))!
  assert.equal(deciding.key, 'decision')
  assert.deepEqual(values(deciding), [['download', 'unknown', ''], ['convert', 'not started', ''], ['browser', 'not started', '']])
  assert.equal(deciding.wait, null)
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
  assert.deepEqual(values(explainPlayback(signals({ phase: 'blocked' })))[2], ['browser', 'press play', ''])
  const request = explainPlayback(signals({ phase: 'error', problem: { title: 'Cannot play', description: 'Unsupported', actions: ['release'] } }))!
  assert.equal(request.evidence, 'Unsupported')
  assert.equal(request.wait, null)
  assert.deepEqual(request.facts.at(-1), ['Reported error', 'Unsupported'])
})

test('every state fills the whole chain, so no line comes or goes', () => {
  const states: Array<Partial<PlaybackSignals>> = [
    { waitingMs: 100 }, { statusAge: 6001 }, { decision: null, status: null }, { phase: 'blocked' },
    { phase: 'error', problem: { title: 'Cannot play', description: 'Unsupported', actions: [] } },
    { status: partial({ peers: [] }) }, { decision: direct, status: status({ session: null }) }, { phase: 'playing', status: status({ session: session({ speed: 0.5, readyUntil: 5 }) }) },
  ]
  for (const over of states) {
    const model = explainPlayback(signals({ ...sized, ...over }))!
    assert.deepEqual(model.steps.map(step => step.id), ['download', 'convert', 'browser'], model.key)
    assert.ok(model.steps.every(step => step.value), model.key)
    assert.ok(model.title && model.evidence, model.key)
  }
})

test('a failed browser repackage marks the convert step stopped, not working', () => {
  const decision = { mode: 'browser-remux' as const, reason: 'Audio', duration: 90, url: '/raw', audio: 0 }
  const model = explainPlayback(signals({ decision, phase: 'error', problem: { title: 'This browser could not repackage the file', description: 'Failed to fetch', actions: ['retry', 'server'] } }))!
  assert.equal(model.kind, 'error')
  assert.deepEqual(values(model)[1], ['convert', 'stopped', 'bad'])
  // Other errors leave the chain alone
  const direct = explainPlayback(signals({ decision: { mode: 'direct', reason: '', duration: 90, url: '/raw' }, phase: 'error', problem: { title: 'x', description: 'y', actions: [] } }))!
  assert.notEqual(values(direct)[1]?.[1], 'stopped')
})

test('an error names the step that failed, and a failed conversion outranks the player error it causes', () => {
  const failure = { phase: 'error' as const, problem: { title: 'This browser rejected the stream', description: 'Media failed to decode (media error 3)', actions: ['retry' as const], step: 'browser' as const } }
  const browser = explainPlayback(signals({ ...failure, status: status({ session: session({ readyUntil: 98 }) }) }))!
  assert.equal(browser.wait, 'browser')
  assert.deepEqual(values(browser).slice(1), [['convert', '98 s ahead', 'ok'], ['browser', 'stopped', 'bad']])
  const server = explainPlayback(signals({ ...failure, status: status({ session: session({ failed: true, running: false }) }) }))!
  assert.equal(server.key, 'conversion-error')
  assert.equal(server.wait, 'convert')
})

test('a wait for an audio file’s probe doesn’t speak of video', () => {
  const probing = signals({ decision: null, status: status({ preparation: 'probing', session: null }), waitingMs: 2000 })
  assert.equal(explainPlayback(probing)!.title, 'Checking the video format')
  const audio = explainPlayback({ ...probing, audio: true })!
  assert.deepEqual([audio.title, audio.evidence], ['Checking the audio format', 'Reading the audio track'])
})
