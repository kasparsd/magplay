import { mock, test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { PlaybackDecision, ProbeResult, ProgressEntry, ProgressUpdate, TorrentInfo } from '@magplay/api-contract'
import { PlaybackController, playRequested, PAUSE_GRACE_MS, RESUMED_MS } from './playback-controller.ts'
import type { PlaybackDeps, PlayerSnapshot } from './playback-controller.ts'
import { ApiError } from './api.ts'

const ih = 'a'.repeat(40)
const info: ProbeResult = {
  duration: 90,
  startTime: 0,
  container: 'mp4',
  isWebm: false,
  audio: [
    { index: 0, codec: 'aac', channels: 2, language: 'eng', title: null, default: true },
    { index: 1, codec: 'aac', channels: 2, language: 'fra', title: null, default: false },
  ],
  subtitles: [],
  externalSubtitles: [],
}
const file = (idx: number) => ({ idx, name: `Show.S01E0${idx + 1}.mp4`, size: 1, isVideo: true, isAudio: false, isSub: false, isProgram: false, season: 1, episode: idx + 1 })
const torrent: TorrentInfo = { infoHash: ih, name: 'Show', files: [file(0), file(1)], warning: null }
const direct = (url = `/raw/${ih}/0`): PlaybackDecision => ({ mode: 'direct', reason: 'plays as is', duration: 90, url })

/** Just enough of a video element: events, play()/pause() and the properties the controller reads. */
class FakeVideo extends EventTarget {
  src = ''
  currentTime = 0
  duration = NaN
  readyState = 0
  paused = true
  ended = false
  playbackRate = 1
  defaultPlaybackRate = 1
  volume = 1
  muted = false
  controls = true
  error = null
  buffered = { length: 0, start: () => 0, end: () => 0 }
  seekable = { length: 0, start: () => 0, end: () => 0 }
  track = { mode: 'hidden', cues: [], addCue () {}, removeCue () {} }
  addTextTrack () { return this.track }
  canPlayType () { return '' }
  removeAttribute (name: string) { if (name === 'src') this.src = '' }
  load () {}
  play () {
    this.paused = false
    this.readyState = 4
    this.dispatchEvent(new Event('playing'))
    return Promise.resolve()
  }

  pause () {
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }
}

/** A fake API: each request waits for the test to answer it, and rejects when its signal aborts. */
function fakeApi () {
  const pending: Array<{ url: string, body: unknown, signal: AbortSignal | null | undefined, resolve: (value: unknown) => void, reject: (err: unknown) => void }> = []
  const api = ((url: string, options: { json?: unknown, signal?: AbortSignal | null } = {}) => new Promise<unknown>((resolve, reject) => {
    pending.push({ url, body: options.json, signal: options.signal, resolve, reject })
    options.signal?.addEventListener('abort', () => { reject(new DOMException('Aborted', 'AbortError')) }, { once: true })
  })) as PlaybackDeps['api']
  /** The oldest unanswered request for `path`, or under it when `path` ends with a slash. */
  async function next (path: string) {
    const matches = (url: string): boolean => path.endsWith('/') ? url.startsWith(path) : url.split('?')[0] === path
    for (let i = 0; i < 50; i++) {
      const index = pending.findIndex(r => matches(r.url))
      if (index >= 0) return pending.splice(index, 1)[0]!
      await new Promise(resolve => setImmediate(resolve))
    }
    throw new Error(`no request for ${path}; pending: ${pending.map(r => r.url).join(', ')}`)
  }
  return {
    api,
    pending,
    next,
    async respond (path: string, value: unknown) { (await next(path)).resolve(value) },
  }
}

/** The saved history of file 0, in memory. */
function fakeHistory (entry: ProgressEntry | null = null) {
  const saves: ProgressUpdate[] = []
  const store: PlaybackDeps['history'] = {
    progress: () => Promise.resolve(entry ? { 0: entry } : {}),
    save: (_ih, _idx, update) => { saves.push(update); return Promise.resolve() },
  }
  return { saves, store }
}

function setup (deps: Partial<PlaybackDeps> = {}) {
  const server = fakeApi()
  const history = fakeHistory()
  const video = new FakeVideo()
  const beacons: string[] = []
  const visits: string[] = []
  const player = new PlaybackController({
    ih,
    idx: 0,
    video: video as unknown as HTMLVideoElement,
    navigate: url => { visits.push(url) },
    deps: {
      api: server.api,
      fetch: () => Promise.reject(new Error('no subtitles here')),
      beacon: url => { beacons.push(url) },
      caps: { h264: 'probably' } as unknown as PlaybackDeps['caps'],
      browserRemux: true,
      mediaSession: null,
      history: history.store,
      ...deps,
    },
  })
  return { server, video, beacons, visits, player, saves: history.saves }
}

/** Waits until the controller's snapshot passes `check`. */
async function until (player: PlaybackController, check: (s: PlayerSnapshot) => boolean): Promise<PlayerSnapshot> {
  for (let i = 0; i < 50; i++) {
    const s = player.getSnapshot()
    if (check(s)) return s
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail(`snapshot never matched: ${JSON.stringify({ phase: player.getSnapshot().phase, overlay: player.getSnapshot().overlay })}`)
}

test('activation probes, asks for playback with its tab, and plays the decision', async () => {
  const { server, video, player } = setup()
  let notified = 0
  player.subscribe(() => { notified++ })
  player.activate()
  assert.equal(player.getSnapshot().phase, 'loading')
  await server.respond(`/api/torrents/${ih}`, torrent)
  await server.respond('/api/probe/', info)
  const play = await server.next('/api/play')
  const { tab, ...body } = play.body as { tab: unknown }
  assert.deepEqual(body, { ih, idx: 0, audio: 0, start: 0, caps: { h264: 'probably' }, browserRemux: true })
  assert.equal(typeof tab, 'string')
  play.resolve(direct())
  const s = await until(player, s => s.phase === 'playing')
  assert.equal(video.src, `/raw/${ih}/0`)
  assert.equal(s.decision?.mode, 'direct')
  assert.equal(s.next?.idx, 1, 'the next video in the torrent')
  assert.ok(notified > 0)
  // Snapshots are stable until something changes
  assert.equal(player.getSnapshot(), player.getSnapshot())
  player.dispose()
})

test('an audio switch while the first request is pending closes the stale session and keeps only the latest', async () => {
  const { server, beacons, player } = setup()
  player.activate()
  await server.respond('/api/probe/', info)
  const first = await server.next('/api/play')
  player.setAudio(1)
  first.resolve({ mode: 'remux', reason: 'r', duration: 90, url: '/hls/one/index.m3u8', session: 'one', growing: false, subtitles: [] })
  const second = await server.next('/api/play')
  assert.equal((second.body as { audio: number }).audio, 1)
  assert.deepEqual(beacons, ['/api/play/one'], 'the superseded session is stopped')
  second.resolve(direct())
  const s = await until(player, s => s.decision !== null)
  assert.equal(s.decision?.url, `/raw/${ih}/0`)
  assert.equal(s.audio, 1)
  player.dispose()
})

test('leaving during the probe starts nothing; a restored activation is a new tab and plays', async () => {
  const { server, beacons, player } = setup()
  player.activate()
  const probe = await server.next('/api/probe/')
  const firstTab = beacons.length
  player.suspend()
  probe.resolve(info) // too late: its signal was aborted
  assert.equal(beacons.length, firstTab + 1)
  const closedTab = beacons.at(-1)
  assert.match(closedTab ?? '', /^\/api\/play\/tab\//)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(server.pending.filter(r => r.url === '/api/play').length, 0)

  player.activate()
  await server.respond('/api/probe/', info)
  const play = await server.next('/api/play')
  assert.notEqual(`/api/play/tab/${(play.body as { tab: string }).tab}`, closedTab, 'a restored activation uses a new tab id')
  play.resolve(direct())
  await until(player, s => s.phase === 'playing')
  player.dispose()
})

test('a file the torrent does not have asks to go back instead of retrying', async () => {
  const { server, player } = setup()
  player.activate()
  ;(await server.next('/api/probe/')).reject(new ApiError('No such file', 404))
  const s = await until(player, s => s.overlay?.kind === 'missing')
  assert.equal(s.phase, 'idle')
  player.dispose()
})

test('a failed playback request is an error with Try again, and retry plays from where it was', async () => {
  const { server, player } = setup()
  player.activate()
  await server.respond('/api/probe/', info)
  ;(await server.next('/api/play')).reject(new ApiError('Busy', 503))
  const s = await until(player, s => s.phase === 'error')
  assert.deepEqual(s.problem?.actions, ['retry'])
  player.retry()
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing' && s.problem === null)
  player.dispose()
})

test('the speed notice clears itself, but not a message that replaced it', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { player } = setup()
    player.stepSpeed(1)
    assert.deepEqual(player.getSnapshot().overlay, { kind: 'notice', text: 'Speed 1.25×' })
    assert.equal(player.getSnapshot().media.rate, 1.25)
    mock.timers.tick(1200)
    assert.equal(player.getSnapshot().overlay, null)

    player.stepSpeed(-1)
    ;(player as unknown as { setOverlay: (o: unknown) => void }).setOverlay({ kind: 'warn', text: 'Other' })
    mock.timers.tick(1200)
    assert.deepEqual(player.getSnapshot().overlay, { kind: 'warn', text: 'Other' })
    player.dispose()
  } finally { mock.timers.reset() }
})

test('the end of a video counts down to the next one; playing again cancels it', async () => {
  const { server, video, visits, player } = setup()
  player.activate()
  await server.respond(`/api/torrents/${ih}`, torrent)
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing')
  mock.timers.enable({ apis: ['setInterval'] })
  try {
    video.dispatchEvent(new Event('ended'))
    assert.deepEqual(player.getSnapshot().overlay, { kind: 'countdown', next: file(1), left: 10 })
    mock.timers.tick(3000)
    assert.equal((player.getSnapshot().overlay as { left: number }).left, 7)
    video.dispatchEvent(new Event('play'))
    assert.equal(player.getSnapshot().overlay, null)
    mock.timers.tick(10_000)
    assert.deepEqual(visits, [])

    video.dispatchEvent(new Event('ended'))
    mock.timers.tick(10_000)
    assert.deepEqual(visits, [`/play/${ih}/1`])
  } finally {
    mock.timers.reset()
    player.dispose()
  }
})

const hls = (session: string): PlaybackDecision => ({ mode: 'remux', reason: 'r', duration: 90, url: `/hls/${session}/index.m3u8`, session, growing: false, subtitles: [] })

test('a pause keeps the video loaded for a minute, and Play carries on without a new request', async t => {
  const { server, video, beacons, player } = setup()
  player.activate()
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  player.togglePlay()
  assert.equal(player.getSnapshot().phase, 'paused')
  assert.equal(playRequested(player.getSnapshot()), false)
  t.mock.timers.tick(PAUSE_GRACE_MS - 1)
  assert.ok(player.getSnapshot().decision, 'still loaded')
  assert.equal(video.src, `/raw/${ih}/0`)
  assert.deepEqual(beacons, [])
  player.togglePlay()
  assert.equal(player.getSnapshot().phase, 'playing')
  t.mock.timers.tick(PAUSE_GRACE_MS)
  assert.ok(player.getSnapshot().decision, 'resuming called off the release')
  assert.equal(server.pending.filter(r => r.url === '/api/play').length, 0)
  player.dispose()
})

test('a minute into a pause the session and the media requests stop; Play starts again from the same position', async t => {
  const { server, video, beacons, player } = setup()
  video.canPlayType = () => ''
  player.activate()
  await server.respond('/api/probe/', info)
  const first = await server.next('/api/play')
  first.resolve(direct())
  await until(player, s => s.phase === 'playing')
  video.currentTime = 30
  t.mock.timers.enable({ apis: ['setTimeout'] })
  player.togglePlay()
  t.mock.timers.tick(PAUSE_GRACE_MS)
  t.mock.timers.reset()
  let s = player.getSnapshot()
  assert.equal(s.phase, 'paused')
  assert.equal(s.decision, null)
  assert.equal(s.media.position, 30)
  assert.equal(video.src, '', 'the browser has nothing left to download')
  assert.deepEqual(beacons, [`/api/play/tab/${(first.body as { tab: string }).tab}`])

  player.seek(45)
  assert.equal(player.getSnapshot().media.position, 45)
  assert.equal(server.pending.filter(r => r.url === '/api/play').length, 0, 'seeking while stopped starts nothing')

  player.togglePlay()
  const second = await server.next('/api/play')
  assert.equal((second.body as { start: number }).start, 45)
  assert.notEqual((second.body as { tab: string }).tab, (first.body as { tab: string }).tab)
  second.resolve(direct())
  s = await until(player, s => s.phase === 'playing')
  assert.equal(video.src, `/raw/${ih}/0`)
  player.dispose()
})

test('a pause the page did not ask for, as from picture in picture, releases the HLS session too', async t => {
  const { server, video, beacons, player } = setup()
  player.activate()
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', { ...hls('one'), mode: 'direct', url: `/raw/${ih}/0` })
  await until(player, s => s.phase === 'playing')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  video.pause()
  assert.equal(player.getSnapshot().phase, 'paused')
  t.mock.timers.tick(PAUSE_GRACE_MS)
  assert.equal(player.getSnapshot().decision, null)
  assert.ok(beacons.includes('/api/play/one'))
  player.dispose()
})

test('stopping while the playback request is unanswered cancels it and closes the tab', async () => {
  const { server, beacons, player } = setup()
  player.activate()
  await server.respond('/api/probe/', info)
  const play = await server.next('/api/play')
  assert.equal(playRequested(player.getSnapshot()), true)
  player.togglePlay()
  assert.equal(play.signal?.aborted, true)
  assert.deepEqual(beacons, [`/api/play/tab/${(play.body as { tab: string }).tab}`])
  assert.equal(player.getSnapshot().phase, 'paused')
  player.togglePlay()
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing')
  player.dispose()
})

test('pausing again before the resume is reported still releases the playback', async t => {
  const { server, video, player } = setup()
  player.activate()
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  player.togglePlay()
  player.togglePlay()
  player.togglePlay()
  // The second Play's events, arriving after the pause
  video.dispatchEvent(new Event('play'))
  video.dispatchEvent(new Event('playing'))
  assert.equal(player.getSnapshot().phase, 'paused')
  t.mock.timers.tick(PAUSE_GRACE_MS)
  assert.equal(player.getSnapshot().decision, null)
  player.dispose()
})

test('leaving during the pause releases at once, and the restored page stays paused', async () => {
  const { server, video, player } = setup()
  player.activate()
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing')
  player.togglePlay()
  player.suspend()
  assert.equal(video.src, '')
  player.activate()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(player.getSnapshot().phase, 'paused')
  assert.equal(server.pending.filter(r => r.url === '/api/play').length, 0)
  player.dispose()
})

test('stopping during the probe starts nothing until Play', async () => {
  const { server, player } = setup()
  player.activate()
  const probe = await server.next('/api/probe/')
  player.togglePlay()
  assert.equal(probe.signal?.aborted, true)
  assert.equal(player.getSnapshot().phase, 'paused')
  // A page restored from the back/forward cache stays stopped
  player.suspend()
  player.activate()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(server.pending.filter(r => r.url.startsWith('/api/probe/') || r.url === '/api/play').length, 0)
  player.togglePlay()
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing')
  player.dispose()
})

/** Answers status polls, the one waiting and the ones after it, until one is answered `polls` times. */
async function answerStatus (server: ReturnType<typeof fakeApi>, session: unknown, polls = 2) {
  for (let i = 0; i < polls; i++) await server.next(`/api/torrents/${ih}/status`).then(r => { r.resolve({ loaded: false, session }) }, () => {})
}

/** Plays an HLS session natively, as Safari does. */
async function playNative (t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.', configurable: true })
  t.after(() => { Reflect.deleteProperty(navigator, 'vendor') })
  const all = setup()
  t.after(() => { all.player.dispose() })
  all.video.canPlayType = () => 'maybe'
  all.player.activate()
  await all.server.respond('/api/probe/', info)
  await all.server.respond('/api/play', { mode: 'remux', reason: 'container', duration: 90, url: '/hls/x/index.m3u8', session: 'x' })
  await until(all.player, s => s.phase === 'playing')
  // The first poll was sent before there was a session
  await all.server.respond(`/api/torrents/${ih}/status`, { loaded: false, session: null })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(2000)
  all.video.currentTime = 42
  all.video.dispatchEvent(new Event('timeupdate'))
  const poll = async () => await all.server.next(`/api/torrents/${ih}/status`)
  const fail = (code: number) => { Object.assign(all.video, { error: { code, message: 'gone' }, readyState: 0 }); all.video.dispatchEvent(new Event('error')) }
  return { ...all, poll, fail }
}

test('a stream lost to a server restart waits for the server and starts again where it was', async t => {
  const { server, player, poll, fail } = await playNative(t)
  ;(await poll()).resolve({ loaded: false, session: { id: 'x' } })
  await until(player, s => s.status !== null)
  fail(4)
  ;(await poll()).reject(new TypeError('Failed to fetch'))
  assert.equal((await until(player, s => s.offline)).phase, 'buffering')
  t.mock.timers.tick(1000)
  ;(await poll()).resolve({ loaded: false, session: null })
  const again = await server.next('/api/play')
  assert.equal((again.body as { start: number }).start, 42)
  // Gone again while asking: the request repeats, too
  again.reject(new TypeError('Failed to fetch'))
  await until(player, s => s.offline)
  t.mock.timers.tick(1000)
  assert.equal(((await server.next('/api/play')).body as { start: number }).start, 42)
})

test('a direct file whose connection broke silently starts again once the server is back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const { server, video, player } = setup()
  t.after(() => { player.dispose() })
  await play(server, player)
  const poll = async (answer: (r: Awaited<ReturnType<typeof server.next>>) => void) => {
    answer(await server.next(`/api/torrents/${ih}/status`))
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(2000)
  }
  await poll(r => { r.resolve({ loaded: false, session: null }) })
  video.currentTime = 20
  video.dispatchEvent(new Event('waiting'))
  await poll(r => { r.reject(new TypeError('Failed to fetch')) })
  await poll(r => { r.resolve({ loaded: false, session: null }) })
  await poll(r => { r.resolve({ loaded: false, session: null }) })
  assert.ok(!server.pending.some(r => r.url === '/api/play')) // it may still go on by itself
  await poll(r => { r.resolve({ loaded: false, session: null }) })
  assert.equal(((await server.next('/api/play')).body as { start: number }).start, 20)
})

/** Plays with a mocked clock; `second()` lets one pass, with the playhead at `at`. */
async function playSeconds (t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const all = setup()
  t.after(() => { all.player.dispose() })
  await play(all.server, all.player)
  const second = async (at: number, event = 'timeupdate') => {
    if (at !== all.video.currentTime) {
      all.video.currentTime = at
      all.video.dispatchEvent(new Event(event))
    }
    t.mock.timers.tick(1000)
    await new Promise(resolve => setImmediate(resolve))
  }
  return { ...all, second }
}

test('a picture that stands still without a word from the browser is a wait, until it moves again', async t => {
  const { server, video, player, second } = await playSeconds(t)
  for (const at of [10, 11, 12]) await second(at)
  assert.equal(player.getSnapshot().phase, 'playing')
  // As WebKit does when it runs out of video
  video.dispatchEvent(new Event('waiting'))
  video.dispatchEvent(new Event('playing'))
  ;(await server.next(`/api/torrents/${ih}/status`)).reject(new TypeError('Failed to fetch'))
  for (let i = 0; i < 3; i++) await second(12)
  const { phase, waitingAt, offline } = player.getSnapshot()
  assert.deepEqual({ phase, offline }, { phase: 'buffering', offline: true })
  assert.ok(Date.now() - waitingAt >= 2000) // counted from when it stopped
  await second(12.5)
  assert.equal(player.getSnapshot().phase, 'playing')
})

test('a paused or ended video that stands still is not a wait', async t => {
  const { video, player, second } = await playSeconds(t)
  await second(10)
  player.pause()
  for (let i = 0; i < 3; i++) await second(10)
  assert.equal(player.getSnapshot().phase, 'paused')
  player.togglePlay()
  video.ended = true
  for (let i = 0; i < 3; i++) await second(10)
  assert.equal(player.getSnapshot().phase, 'playing')
})

test('a stream lost during a pause stays paused, and Play starts it again', async t => {
  const { server, player, poll, fail } = await playNative(t)
  player.pause()
  fail(4)
  ;(await poll()).resolve({ loaded: false, session: null })
  await until(player, s => s.status !== null)
  assert.equal(player.getSnapshot().phase, 'paused')
  assert.ok(!server.pending.some(r => r.url === '/api/play'))
  player.togglePlay()
  assert.equal(((await server.next('/api/play')).body as { start: number }).start, 42)
})

test('a session the server no longer has is replaced once, not over and over', async t => {
  const { server, player, poll } = await playNative(t)
  ;(await poll()).resolve({ loaded: false, session: null })
  ;(await server.next('/api/play')).resolve({ mode: 'remux', reason: 'container', duration: 90, url: '/hls/y/index.m3u8', session: 'y' })
  await until(player, s => s.phase === 'playing')
  t.mock.timers.tick(2000)
  ;(await poll()).resolve({ loaded: false, session: null })
  await until(player, s => s.status !== null)
  assert.ok(!server.pending.some(r => r.url === '/api/play'))
})

test('a session lost in a restart is replaced only once the browser has nearly played what it buffered', async t => {
  const { server, video, player, poll } = await playNative(t)
  video.buffered = { length: 1, start: () => 0, end: () => 80 }
  // However long the server has been back: 42 to 76 s is all buffered
  for (const at of [42, 60, 76]) {
    video.currentTime = at
    ;(await poll()).resolve({ loaded: false, session: null })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(!server.pending.some(r => r.url === '/api/play'), `replaced at ${at}`)
    assert.equal(player.getSnapshot().phase, 'playing')
    t.mock.timers.tick(2000)
  }
  video.currentTime = 78
  ;(await poll()).resolve({ loaded: false, session: null })
  assert.equal(((await server.next('/api/play')).body as { start: number }).start, 78)
})

test('a stream the browser refuses from a server that is there is an error, without another try', async t => {
  const { server, player, poll, fail } = await playNative(t)
  ;(await poll()).resolve({ loaded: false, session: { id: 'x' } })
  await until(player, s => s.status !== null)
  fail(4)
  ;(await poll()).resolve({ loaded: false, session: { id: 'x' } })
  assert.equal((await until(player, s => s.phase === 'error')).problem?.title, 'This browser rejected the stream')
  assert.ok(!server.pending.some(r => r.url === '/api/play'))
})

test('when this browser cannot repackage, "Convert on the server" plays again with the server converting', async () => {
  const { server, player } = setup({ startBrowserRemux: () => Promise.reject(new Error('no WebCodecs')) })
  player.activate()
  await server.respond(`/api/torrents/${ih}`, torrent)
  await server.respond('/api/probe/', info)
  const first = await server.next('/api/play')
  assert.equal((first.body as { browserRemux: boolean }).browserRemux, true)
  first.resolve({ mode: 'browser-remux', reason: 'converting AC3 audio to AAC, in the browser', duration: 90, url: `/raw/${ih}/0`, audio: 0 })
  const failed = await until(player, s => s.problem !== null)
  assert.deepEqual(failed.problem?.actions, ['server', 'release'])
  player.convertOnServer()
  const again = await server.next('/api/play')
  assert.equal((again.body as { browserRemux: boolean }).browserRemux, false)
  player.dispose()
})

test('a browser conversion that fails while playing offers Try again and the server', async () => {
  let fail: (title: string, detail: string) => void = () => {}
  const { server, player } = setup({ startBrowserRemux: (_video, options) => { fail = options.onError; return Promise.resolve({ stats: () => ({ ahead: 0, speed: null, done: false }), dispose () {} }) } })
  player.activate()
  await server.respond(`/api/torrents/${ih}`, torrent)
  await server.respond('/api/probe/', info)
  const play = await server.next('/api/play')
  play.resolve({ mode: 'browser-remux', reason: 'converting AC3 audio to AAC, in the browser', duration: 90, url: `/raw/${ih}/0`, audio: 0 })
  await until(player, s => s.decision?.mode === 'browser-remux' && s.phase !== 'loading')
  fail('Playback stopped', 'The browser rejected converted media')
  answerStatus(server, null).catch(() => {})
  const s = await until(player, s => s.problem !== null)
  assert.deepEqual(s.problem?.actions, ['retry', 'server'])
  player.dispose()
})

/** Activates, answers the probe, and plays the first decision. */
async function play (server: ReturnType<typeof fakeApi>, player: PlaybackController) {
  player.activate()
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', direct())
  await until(player, s => s.phase === 'playing')
}

test('an unfinished saved position resumes at once, a little earlier, and offers Start over for a while', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const history = fakeHistory({ position: 40, duration: 90, completed: false, at: 1 })
  const { server, video, player } = setup({ history: history.store })
  player.activate()
  await server.respond('/api/probe/', info)
  const request = await server.next('/api/play')
  assert.equal((request.body as { start: number }).start, 35)
  assert.equal(player.getSnapshot().resumed, 40)
  video.currentTime = 35
  request.resolve(direct())
  await until(player, s => s.phase === 'playing')
  assert.equal(history.saves.length, 0, 'the replayed seconds don’t move the saved position back')
  video.currentTime = 41
  video.dispatchEvent(new Event('seeked'))
  assert.deepEqual(history.saves.map(s => s.position), [41])
  t.mock.timers.tick(RESUMED_MS)
  assert.equal(player.getSnapshot().resumed, null)
  player.dispose()
})

test('native HLS follows the playlist’s start, and is sought only if it did not', async t => {
  Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.', configurable: true })
  t.after(() => { Reflect.deleteProperty(navigator, 'vendor') })
  for (const [startedAt, position] of [[35.2, 35.2], [0, 35]] as const) {
    const history = fakeHistory({ position: 40, duration: 90, completed: false, at: 1 })
    const { server, video, player } = setup({ history: history.store })
    video.canPlayType = () => 'maybe'
    player.activate()
    await server.respond('/api/probe/', info)
    await server.respond('/api/play', { mode: 'remux', reason: 'container', duration: 90, url: '/hls/x/index.m3u8', session: 'x' })
    await until(player, () => video.src === '/hls/x/index.m3u8')
    video.currentTime = startedAt
    video.dispatchEvent(new Event('loadedmetadata'))
    assert.equal(video.currentTime, position)
    player.dispose()
  }
})

test('a stream Safari cannot decode is reported as the browser’s failure, not waited on forever', async t => {
  Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.', configurable: true })
  t.after(() => { Reflect.deleteProperty(navigator, 'vendor') })
  const { server, video, player } = setup()
  video.canPlayType = () => 'maybe'
  video.play = () => Promise.resolve()
  player.activate()
  await server.respond('/api/probe/', info)
  await server.respond('/api/play', { mode: 'remux', reason: 'container', duration: 90, url: '/hls/x/index.m3u8', session: 'x' })
  await until(player, () => video.src === '/hls/x/index.m3u8')
  Object.assign(video, { error: { code: 3, message: 'Media failed to decode' } })
  video.dispatchEvent(new Event('error'))
  const { phase, problem } = player.getSnapshot()
  assert.equal(phase, 'error')
  assert.deepEqual(problem, { title: 'This browser rejected the stream', description: 'Media failed to decode (media error 3)', actions: ['retry', 'release'], step: 'browser' })
  // Restarting clears the source; a late error from it isn't the new attempt's
  player.retry()
  video.dispatchEvent(new Event('error'))
  assert.equal(player.getSnapshot().phase, 'starting')
  player.dispose()
})

test('Start over plays from the beginning and saves that', async () => {
  const history = fakeHistory({ position: 40, duration: 90, completed: false, at: 1 })
  const { server, player } = setup({ history: history.store })
  player.activate()
  await server.respond('/api/probe/', info)
  await server.next('/api/play')
  player.startOver()
  assert.equal(player.getSnapshot().resumed, null)
  assert.deepEqual(history.saves, [{ position: 0, duration: 90, completed: false }])
  player.dispose()
})

test('a position is saved only when it changed, so an idle tab leaves newer progress alone', async () => {
  const { server, video, player, saves } = setup()
  await play(server, player)
  assert.deepEqual(saves, [{ position: 0, duration: 90, completed: false }])
  video.currentTime = 30
  video.dispatchEvent(new Event('seeked'))
  video.dispatchEvent(new Event('seeked'))
  player.dispose() // leaving at the same position
  assert.deepEqual(saves.map(s => s.position), [0, 30])
})

test('when the saved position can’t be read, playback starts and nothing is overwritten', async () => {
  const saves: ProgressUpdate[] = []
  const { server, video, player } = setup({ history: { progress: () => Promise.reject(new Error('offline')), save: (_ih, _idx, u) => { saves.push(u); return Promise.resolve() } } })
  await play(server, player)
  video.currentTime = 30
  video.dispatchEvent(new Event('seeked'))
  player.dispose()
  assert.deepEqual(saves, [])
})

const track = (idx: number) => ({ ...file(idx), name: `Album/0${idx} - Song_Name.mp3`, isVideo: false, isAudio: true, season: null, episode: null })
const cover = { ...file(9), name: 'cover.jpg', isVideo: false, isAudio: false }
const album: TorrentInfo = { infoHash: ih, name: 'Album', files: [cover, track(1), track(2), track(3)], warning: null }
const probe: ProbeResult = { ...info, duration: 3.3, container: 'mp3', tags: { title: 'Tagged', artist: 'Artist', album: null, albumArtist: null, track: 1, picture: false } }

/** A system media controls stand-in: what is registered, and the metadata. */
function fakeSession () {
  const handlers = new Map<string, MediaSessionActionHandler>()
  const positions: unknown[] = []
  const session = {
    metadata: null as unknown,
    setActionHandler (action: string, handler: MediaSessionActionHandler | null) { handler ? handlers.set(action, handler) : handlers.delete(action) },
    setPositionState (state?: unknown) { positions.push(state) },
  }
  Object.assign(globalThis, { MediaMetadata: class { constructor (init: object) { Object.assign(this, init) } } })
  return { handlers, positions, session, mediaSession: session as unknown as MediaSession }
}

function setupAudio (options: Partial<ConstructorParameters<typeof PlaybackController>[0]> = {}, deps: Partial<PlaybackDeps> = {}, video = new FakeVideo()) {
  const server = fakeApi()
  const history = fakeHistory()
  const tracks: number[] = []
  const visits: string[] = []
  const media = fakeSession()
  const player = new PlaybackController({
    ih,
    idx: 1,
    video: video as unknown as HTMLMediaElement,
    audio: true,
    torrent: album,
    onTrack: f => { tracks.push(f.idx) },
    navigate: url => { visits.push(url) },
    ...options,
    deps: { api: server.api, beacon: () => {}, caps: {} as PlaybackDeps['caps'], browserRemux: false, mediaSession: media.mediaSession, history: history.store, ...deps },
  })
  return { server, video, player, tracks, visits, saves: history.saves, ...media }
}

/** Activates, answers the probe and plays directly; the element reports `duration` seconds. */
async function listen (all: ReturnType<typeof setupAudio>, duration = 200) {
  all.player.activate()
  await all.server.respond('/api/probe/', probe)
  all.video.duration = duration
  await all.server.respond('/api/play', { ...direct(`/raw/${ih}/1`), duration: 3.3 })
  await until(all.player, s => s.phase === 'playing')
}

test('audio knows its neighbours among the tracks at once, and adds no text track', async () => {
  const video = new FakeVideo()
  video.addTextTrack = () => { throw new Error('no text track for audio') }
  const all = setupAudio({ idx: 2 }, {}, video)
  const s = all.player.getSnapshot()
  assert.equal(s.previous?.idx, 1)
  assert.equal(s.next?.idx, 3)
  assert.equal(s.media.pipAllowed, false)
  await listen(all)
  assert.ok(!all.server.pending.some(r => r.url === `/api/torrents/${ih}`), 'the torrent is not asked for again')
  all.player.setSubtitles('file:1')
  all.player.togglePip()
  assert.equal(all.player.getSnapshot().subtitles, '')
  assert.deepEqual(all.player.getSnapshot().subtitleOptions, [])
  all.player.dispose()
})

test('the media controls have previous and next tracks and the tags, and a new controller takes them over', async () => {
  const all = setupAudio()
  assert.deepEqual([...all.handlers.keys()].sort(), ['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward'])
  assert.deepEqual({ ...all.session.metadata as object }, { title: '01 - Song Name', artist: '', album: 'Album', artwork: [] })
  await listen(all)
  assert.deepEqual({ ...all.session.metadata as object }, { title: 'Tagged', artist: 'Artist', album: 'Album', artwork: [] })
  all.player.setArtwork('/art/x/1')
  assert.deepEqual((all.session.metadata as { artwork: unknown }).artwork, [{ src: '/art/x/1' }])
  assert.deepEqual(all.positions.at(-1), { duration: 200, position: 0, playbackRate: 1 })
  all.player.dispose()
  assert.equal(all.handlers.size, 0)
  const next = setupAudio({ idx: 3 }, { mediaSession: all.mediaSession })
  assert.ok(all.handlers.has('previoustrack'))
  assert.ok(!all.handlers.has('nexttrack'), 'the last track')
  next.player.dispose()
})

test('Previous restarts a track past 3 s, or with none before, and else changes to it', async () => {
  const all = setupAudio({ idx: 2 })
  await listen(all)
  all.video.currentTime = 10
  all.player.playPrevious()
  assert.equal(all.video.currentTime, 0)
  all.video.currentTime = 2
  all.player.playPrevious()
  assert.deepEqual(all.tracks, [1])
  all.player.dispose()

  const first = setupAudio()
  await listen(first)
  first.video.currentTime = 2
  first.player.playPrevious()
  assert.equal(first.video.currentTime, 0)
  assert.deepEqual(first.tracks, [])
  first.player.dispose()
})

test('the end of a track goes straight to the next, and the old controller hears nothing after that', async () => {
  const all = setupAudio()
  await listen(all)
  all.video.currentTime = 200
  all.video.dispatchEvent(new Event('ended'))
  assert.deepEqual(all.tracks, [2])
  assert.equal(all.player.getSnapshot().overlay, null)
  assert.deepEqual(all.saves.at(-1), { position: 200, duration: 200, completed: true })
  all.player.dispose()

  // The next controller, on the same element: an end before it has loaded isn't its own
  const next = setupAudio({ idx: 2, fresh: true }, {}, all.video)
  next.player.activate()
  all.video.dispatchEvent(new Event('ended'))
  all.video.dispatchEvent(new Event('pause'))
  assert.deepEqual(next.tracks, [])
  assert.deepEqual(next.saves, [])
  assert.equal(next.player.getSnapshot().phase, 'loading')
  next.player.dispose()
})

test('without onTrack audio navigates to the listen page, and the last track just ends', async () => {
  const all = setupAudio({ onTrack: undefined })
  all.player.playNext()
  assert.deepEqual(all.visits, [`/listen/${ih}/2`])
  all.player.dispose()
  const last = setupAudio({ idx: 3, onTrack: undefined })
  await listen(last)
  last.video.dispatchEvent(new Event('ended'))
  assert.equal(last.player.getSnapshot().phase, 'idle')
  assert.deepEqual(last.visits, [])
  last.player.dispose()
})

test('the browser’s duration wins over the probe’s for the seek bar, seeking and saving', async () => {
  const all = setupAudio()
  assert.equal(all.player.getSnapshot().media.duration, 0)
  await listen(all)
  assert.equal(all.player.getSnapshot().media.duration, 200)
  all.player.seek(150)
  assert.equal(all.video.currentTime, 150)
  all.video.dispatchEvent(new Event('seeked'))
  assert.deepEqual(all.saves.at(-1), { position: 150, duration: 200, completed: false })
  // Released after a pause, the element no longer knows it
  all.player.stop()
  all.video.duration = NaN
  all.player.seek(120)
  assert.equal(all.player.getSnapshot().media.position, 120)
  assert.equal(all.player.getSnapshot().media.duration, 200)
  all.player.dispose()
})

test('audio resumes by the saved duration, and a fresh track starts from the beginning', async () => {
  for (const [fresh, start] of [[false, 95], [true, 0]] as const) {
    const history = fakeHistory()
    history.store.progress = () => Promise.resolve({ 1: { position: 100, duration: 700, completed: false, at: 1 } })
    const all = setupAudio({ fresh }, { history: history.store })
    all.player.activate()
    await all.server.respond('/api/probe/', probe)
    const request = await all.server.next('/api/play')
    assert.equal((request.body as { start: number }).start, start)
    all.video.duration = 700
    all.video.currentTime = start
    request.resolve(direct())
    await until(all.player, s => s.phase === 'playing')
    all.video.currentTime = 200
    all.video.dispatchEvent(new Event('seeked'))
    assert.equal(history.saves.at(-1)?.position, 200)
    all.player.dispose()
  }
})

test('audio keeps its own speed', t => {
  const values = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v) } } })
  t.after(() => { Reflect.deleteProperty(globalThis, 'localStorage') })
  const all = setupAudio()
  all.player.setSpeed(1.5)
  all.player.dispose()
  assert.deepEqual([...values.keys()], ['magplay:player:audioSpeed'])
})

test('blocked autoplay waits for Play, without a muted try', async () => {
  const all = setupAudio()
  let plays = 0
  all.video.play = () => { plays++; return Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })) }
  all.player.activate()
  await all.server.respond('/api/probe/', probe)
  await all.server.respond('/api/play', direct())
  await until(all.player, s => s.phase === 'blocked')
  assert.equal(plays, 1)
  assert.equal(all.video.muted, false)
  all.player.dispose()
})

test('a file the browser cannot play is not called a video', async () => {
  const all = setupAudio()
  all.player.activate()
  await all.server.respond('/api/probe/', probe)
  ;(await all.server.next('/api/play')).reject(new ApiError('ALAC', 422))
  const s = await until(all.player, s => s.phase === 'error')
  assert.equal(s.problem?.title, 'This browser cannot play this file')
  assert.deepEqual(s.problem?.actions, ['release'])
  all.player.dispose()
})

test('the next track is probed once, with under 30 s left', async () => {
  const all = setupAudio()
  await listen(all)
  const at = (time: number) => { all.video.currentTime = time; all.video.dispatchEvent(new Event('timeupdate')) }
  const probes = () => all.server.pending.filter(r => r.url === `/api/probe/${ih}/2`)
  at(160)
  assert.equal(probes().length, 0)
  at(171)
  at(175)
  assert.equal(probes().length, 1)
  all.player.dispose()
  assert.equal(probes()[0]!.signal?.aborted, true)
})

test('the system’s Play loads a released track again', async () => {
  const all = setupAudio()
  await listen(all)
  all.player.stop()
  all.handlers.get('play')!({ action: 'play' })
  await all.server.next('/api/play')
  all.player.dispose()
})
