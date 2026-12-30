// The playback engine of the video and audio pages, with no rendering: asks the server how to play a file and drives the media element
// directly from /raw, through hls.js, or through an in-page browser remux. It owns sessions and tab fencing, subtitles,
// status polling, progress saves, remembered preferences and the next-episode countdown. A view subscribes and draws
// getSnapshot(); commands are its methods. In every mode video.currentTime is the position in the file.
//
// With `audio`, the element is one <audio> shared by a playlist: each track gets its own controller, made after the
// previous one is disposed. Teardown's load() drops the old source's queued events, so none reach the next one.
//
// Lifetimes (docs/lifecycle.md): one AbortController per activation (activate() to suspend()), per playback attempt
// (the first start, an audio switch or a retry; teardown aborts it) and per subtitle selection. Async work checks
// only its own signal.
import type Hls from 'hls.js'
import { progressEntry, resumePosition } from '@magplay/api-contract'
import type { BrowserCapabilities, PlaybackDecision, ProbeResult, ProgressEntry, ProgressUpdate, TorrentFileInfo, TorrentInfo, TorrentStatus } from '@magplay/api-contract'
import { api, ApiError } from './api.ts'
import type { BrowserRemux, BrowserRemuxOptions, BrowserRemuxStats } from './browser-remux.ts'
import { browserCanRemux, measureCaps } from './capabilities.ts'
import { pickByLanguage, trackName } from './naming.ts'
import { getPreference, PREFERENCE, setPreference } from './preferences.ts'
import { record } from './perf-samples.ts'
import type { PerfSample } from './perf-samples.ts'
import { explainPlayback } from './playback-status.ts'
import type { PlaybackAction, PlaybackPhase, PlaybackProblem, PlaybackSignals, PlaybackStepId } from './playback-status.ts'
import { savedSpeed, speedLabel, steppedSpeed } from './player-speed.ts'
import { preferredSubtitle, subtitleOptions } from './player-tracks.ts'
import type { SubtitleOption } from './player-tracks.ts'
import { watchHistory } from './history.ts'
import type { WatchHistory } from './history.ts'
import { serialLatest, delay as sleep } from './requests.ts'
import { seekTarget, spans } from './seek.ts'
import type { Span } from './seek.ts'
import { parseVtt } from './subtitles.ts'
import { episodeLabel, formatClock as clock } from './format.ts'
import { recall, remember } from './storage.ts'
import { baseName, urls } from './urls.ts'

/** The server's decision for the current session; `complete` is set while no ffmpeg is running for it. */
export type Current = PlaybackDecision & { complete?: boolean }
/** A rejected play() or a failed request: DOMException, ApiError or a network error. */
type Failure = Partial<ApiError> & { name: string, message: string }

/** What covers the video: a chip ('busy' spinner, 'notice', 'warn') or a card that waits for an answer. */
export type Overlay =
  | { kind: 'busy' | 'notice' | 'warn', text: string }
  | { kind: 'countdown', next: TorrentFileInfo, left: number }
  | { kind: 'missing', message: string }

export interface MediaState {
  /** Where playback is, or before the media has loaded, where it was asked to start. */
  position: number
  /** The whole file's duration, 0 while unknown. */
  duration: number
  /** Seconds the browser has buffered past the playhead. */
  ahead: number
  buffered: Span[]
  paused: boolean
  readyState: number
  rate: number
  volume: number
  muted: boolean
  pip: boolean
  /** The browser offers picture in picture and the video doesn't forbid it. */
  pipAllowed: boolean
}

export interface PlayerSnapshot {
  ih: string
  idx: number
  /** When this snapshot was taken; it is taken again at least every second while active. */
  now: number
  active: boolean
  phase: PlaybackPhase
  problem: PlaybackProblem | null
  /** What the busy spinner says until playback resumes ("Switching audio…"). */
  starting: string
  waitingAt: number
  statusAt: number
  slowSamples: number
  /** The server didn't answer the last request; the player keeps asking. */
  offline: boolean
  decision: Current | null
  info: ProbeResult | null
  torrent: TorrentInfo | null
  /** This file's entry in the torrent's file list. */
  file: TorrentFileInfo | null
  /** The next video or, for audio, track in the torrent, if any. */
  next: TorrentFileInfo | null
  /** The track before this one; null for video. */
  previous: TorrentFileInfo | null
  /** Made with the `audio` option. */
  isAudio: boolean
  audio: number
  subtitleOptions: readonly SubtitleOption[]
  /** '' (off), 'embedded:<n>' or 'file:<idx>'. */
  subtitles: string
  /** The latest status poll for the current session. */
  status: TorrentStatus | null
  /** The torrent's download rate over the last few polls, in bytes per second; null before the first. */
  download: number | null
  /** Where a seek past the end of a growing playlist will jump to; 0 when none is waiting. */
  deferredSeek: number
  /** The last 3 minutes of status polls, for the Stats lanes. */
  history: readonly PerfSample[]
  remux: BrowserRemuxStats | null
  overlay: Overlay | null
  /** Where playback resumed from, while Start over is offered; null otherwise. */
  resumed: number | null
  /** How far a growing HLS playlist can be seeked; null for other files. */
  growingEnd: number | null
  media: MediaState
}

export interface PlaybackDeps {
  api: typeof api
  fetch: typeof fetch
  beacon: (url: string) => void
  loadHls: () => Promise<typeof Hls>
  startBrowserRemux: (video: HTMLVideoElement, options: BrowserRemuxOptions) => Promise<BrowserRemux>
  caps: BrowserCapabilities
  browserRemux: boolean
  mediaSession: MediaSession | null
  history: Pick<WatchHistory, 'progress' | 'save'>
}

export interface PlaybackOptions {
  ih: string
  idx: number
  /** The element that plays; a <video>, or for audio an <audio> that outlives the controller. */
  video: HTMLMediaElement
  /** A track of a playlist: tracks follow each other at once, and video-only behaviour is left out. */
  audio?: boolean
  /** Already loaded, so the title and neighbours are known without another request. */
  torrent?: TorrentInfo
  /** Chosen by the listener, or following the previous track: starts from the beginning. */
  fresh?: boolean
  /** Changes to another audio track in place, instead of navigating. */
  onTrack?: ((file: TorrentFileInfo) => void) | undefined
  /** Leaves for another file's page (the next episode). */
  navigate?: (url: string) => void
  deps?: Partial<PlaybackDeps>
}

// Remembered choices, in localStorage through recall()/remember() (stored as "magplay:<key>"):
//   player:volume            0–1
//   player:muted             true | false
//   player:speed             playback rate, 1 = normal
//   player:audioSpeed        the same for audio
//   player:audioLanguage     language code of the last chosen audio track ("eng"), or null
//   player:subtitleLanguage  language code of the last chosen subtitles, "off", or "any" for a track without a language
const PREF = { volume: 'player:volume', muted: 'player:muted', speed: 'player:speed', audioSpeed: 'player:audioSpeed', audio: 'player:audioLanguage', subtitles: 'player:subtitleLanguage' }

const newTab = (): string => Math.random().toString(36).slice(2)
const errorMessage = (err: unknown): string => err instanceof Error ? err.message : String(err)
export const fileLabel = (f: TorrentFileInfo): string => episodeLabel(f) || baseName(f.name)

/** Direct and browser-remux play the whole file's timeline locally: no server session, seeking inside the browser. */
export const isLocal = (decision: { mode: string } | null | undefined): boolean => decision?.mode === 'direct' || decision?.mode === 'browser-remux'
/** The file's ranges on the server, from the latest poll. */
export const fileRanges = (s: PlayerSnapshot): Array<[number, number]> | null => s.status?.loaded ? s.status.file?.ranges ?? null : null
/** The current HLS session's status from the latest poll. */
export const sessionStatus = (s: Pick<PlayerSnapshot, 'decision' | 'status'>): TorrentStatus['session'] =>
  s.decision?.session && s.status?.session?.id === s.decision.session ? s.status.session : null
/** After a failure, or while a question waits for an answer, there is nothing to play or pause. */
export const nothingToPlay = (s: PlayerSnapshot): boolean => ['error', 'idle'].includes(s.phase) && s.media.readyState === 0
/** Playback is running or being prepared, so the play control stops it. */
export const playRequested = (s: Pick<PlayerSnapshot, 'phase' | 'media'>): boolean => ['loading', 'starting', 'playlist', 'buffering'].includes(s.phase) || !s.media.paused

/** For audio, `media.duration` prefers the browser's own: the probe's can be far off (VBR MP3 without a Xing header). */
const durationOf = (s: PlayerSnapshot): number | null => (s.isAudio ? s.media.duration : s.decision?.duration || s.info?.duration) || null
const median = (values: number[]): number => {
  const sorted = values.toSorted((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}
/** Download speed readings kept for their median: about 12 s of polls, so one quiet sample isn't a verdict. */
const RATE_SAMPLES = 6
/** Previous restarts the track when it has played this long. */
const RESTART_AFTER_S = 3
/** The next track is probed once this little is left, so its first bytes are on the server. */
const PREFETCH_S = 30
/** How long a paused video stays loaded, its download and conversion running, before they are released. */
export const PAUSE_GRACE_MS = 60_000

/** How often the server is asked again while it doesn't answer. */
const RECONNECT_MS = 1000
/** A status request without an answer for this long means the server can't be reached. */
const STATUS_TIMEOUT_MS = 10_000
/** A lost stream is replaced once this little of what the browser has buffered is left to play. */
const RECONNECT_BUFFER_S = 3
/** A wait that began while the server was away gets this long to end by itself once it is back. */
const STUCK_MS = 3000
/** A picture that hasn't moved for this long while it should play is waiting for data. */
const STANDSTILL_MS = 1000
/** A stream lost again this soon after it was replaced isn't replaced again, unless the server was away in between. */
const RECONNECT_AGAIN_MS = 30_000

/** No answer from the server itself: a network error, or a proxy in front of it saying so. */
const unreachable = (err: unknown): boolean => err instanceof ApiError ? err.status === 502 || err.status === 504 : !(err instanceof SyntaxError)

/** Resuming starts this much before the saved position. */
const REWIND_S = 5
/** How long Start over is offered once a resumed video plays. */
export const RESUMED_MS = 10_000
/** How often a playing video saves its position; pauses, seeks and leaving save at once. */
const SAVE_EVERY_MS = 10_000
const progressSignature = ({ position, completed }: ProgressUpdate): string => `${Math.floor(position)} ${completed}`

/** The diagnosis inputs for explainPlayback(). */
export function playbackSignals (s: PlayerSnapshot): PlaybackSignals {
  return {
    phase: s.phase,
    decision: s.decision,
    status: s.status,
    statusAge: s.statusAt ? s.now - s.statusAt : s.now - s.waitingAt,
    waitingMs: s.now - s.waitingAt,
    buffer: s.media.ahead,
    position: s.media.position,
    rate: s.media.rate,
    slowSamples: s.slowSamples,
    problem: s.problem,
    offline: s.offline,
    ...(s.isAudio ? { audio: true } : {}),
    ...(s.file ? { fileSize: s.file.size } : {}),
    ...(durationOf(s) ? { duration: durationOf(s)! } : {}),
    ...(s.download != null ? { download: s.download } : {}),
    ...(s.deferredSeek ? { deferredSeek: s.deferredSeek } : {}),
    ...(s.remux ? { remux: s.remux } : {}),
  }
}

export class PlaybackController {
  readonly ih: string
  readonly idx: number
  private readonly video: HTMLMediaElement
  private readonly isAudio: boolean
  private readonly fresh: boolean
  private readonly onTrack: ((file: TorrentFileInfo) => void) | undefined
  private readonly deps: PlaybackDeps
  private readonly navigate: (url: string) => void
  private readonly listeners = new Set<() => void>()
  private readonly requestPlayback = serialLatest()
  /** The video and page listeners, until dispose(). */
  private readonly events = new AbortController()
  /** Null for audio: a text track can't be removed, and the element would collect one per track. */
  private readonly subTrack: TextTrack | null
  private artwork = ''
  /** The duration the browser reported for this track, kept after the source is released. */
  private heardDuration = 0
  private prefetched = false

  private tab = newTab()
  private activation = new AbortController()
  private active = false
  private attempt: AbortController | null = null
  private subtitleLife: AbortController | null = null
  /** Aborted by stop(): the probe and playback requests still waiting for an answer. */
  private halt = new AbortController()
  /** Released after a pause: nothing is loaded, and Play starts again from pendingPosition. */
  private stopped = false
  /** Set while a paused video is still loaded: when it fires, the playback is released. */
  private grace: ReturnType<typeof setTimeout> | undefined
  /** This attempt has shown moving video, so there is something to keep while paused. */
  private played = false
  private cancelNext = (): void => {}
  private lastProgressSave = 0
  /** The position the server was last told or told us; the same one again isn't sent. */
  private savedProgress = ''
  /** False when the saved position couldn't be read, so this page doesn't overwrite it. */
  private progressKnown = false
  private resumed: number | null = null
  private resumedTimer: ReturnType<typeof setTimeout> | undefined
  /** The saved position playback is resuming; the few seconds replayed before it don't replace it. */
  private resumePoint = 0
  private resumeAt = 0
  private hls: Hls | null = null
  private remux: BrowserRemux | null = null

  private info: ProbeResult | null = null
  private decision: Current | null = null
  private torrent: TorrentInfo | null = null
  private file: TorrentFileInfo | null = null
  private next: TorrentFileInfo | null = null
  private previous: TorrentFileInfo | null = null
  private audio = 0
  private pendingPosition = 0 // the intended position while a replacement request is in flight
  private deferredSeek = 0 // a growing playlist starts at the beginning: where to jump once it has been converted that far
  private starting = ''
  private status: TorrentStatus | null = null
  private statusAt = 0
  private rates: number[] = [] // the latest download speed readings
  private history: readonly PerfSample[] = []
  private stalled = false // waiting for data right now
  private stallSeen = false // waited at some point since the last sample
  /** Where the playhead was last seen to move, and when. */
  private moved = { to: -1, at: 0 }
  /** The wait was noticed by the playhead, not reported by the browser, which then may not report its end either. */
  private standstill = false
  private phase: PlaybackPhase = 'loading'
  private problem: PlaybackProblem | null = null
  private waitingAt = Date.now()
  private slowSamples = 0
  private offline = false
  /** Why the browser stopped receiving the stream, until the server says whether it can be replaced. */
  private lost: { problem: PlaybackProblem, network: boolean, at: number } | null = null
  /** The server couldn't be reached at some point since this playback started. */
  private wasOffline = false
  /** When the server last answered again after it couldn't be reached. */
  private backAt = 0
  /** When a lost stream was last replaced; 0 once the server has been away since, which is reason enough to do it again. */
  private reconnectedAt = 0
  /** Ends the pause between status polls. */
  private wakePoll = (): void => {}
  private subtitles = ''
  private lastSubtitles = '' // the last track turned on, for C
  private subtitleChoices: SubtitleOption[] = []
  private overlay: Overlay | null = null
  private autoMuted = false // muted by the autoplay fallback, not by choice

  private snapshot: PlayerSnapshot | null = null
  private notifying = false

  constructor ({ ih, idx, video, audio = false, torrent, fresh = false, onTrack, navigate = url => { location.href = url }, deps = {} }: PlaybackOptions) {
    this.ih = ih
    this.idx = idx
    this.video = video
    this.isAudio = audio
    this.fresh = fresh
    this.onTrack = onTrack
    this.navigate = navigate
    this.deps = {
      api,
      fetch: (...args) => fetch(...args),
      beacon: url => { navigator.sendBeacon(url) },
      loadHls: async () => (await import('hls.js')).default,
      startBrowserRemux: async (...args) => (await import('./browser-remux.ts')).startBrowserRemux(...args),
      ...deps,
      history: deps.history ?? watchHistory,
      caps: deps.caps ?? measureCaps(video, window),
      browserRemux: deps.browserRemux ?? (browserCanRemux(window) && getPreference(PREFERENCE.browserConvert)),
      mediaSession: deps.mediaSession !== undefined ? deps.mediaSession : 'mediaSession' in navigator ? navigator.mediaSession : null,
    }
    this.subTrack = audio ? null : video.addTextTrack('subtitles', 'Subtitles')
    this.listen()
    // Remembered volume, mute and speed; native controls stay off in every mode
    video.controls = false
    const volume = recall(PREF.volume)
    if (typeof volume === 'number' && volume >= 0 && volume <= 1) video.volume = volume
    video.muted = recall(PREF.muted) === true
    this.setSpeed(savedSpeed(recall(this.speedKey())), false)
    this.mediaActions({
      // A released track has no source to play; a system's media controls must load it again
      play: () => { if (this.isAudio && this.stopped) this.togglePlay(); else video.play().catch(console.error) },
      pause: () => { this.pause() },
      seekbackward: d => { this.seekBy(-(d.seekOffset || 10)) },
      seekforward: d => { this.seekBy(d.seekOffset || 10) },
    })
    if (torrent) this.applyTorrent(torrent)
  }

  // Store ---------------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = (): PlayerSnapshot => {
    this.snapshot ??= this.takeSnapshot()
    return this.snapshot
  }

  /** Something changed: the next getSnapshot() takes a new snapshot, and subscribers hear about it once per task. */
  private changed (): void {
    this.snapshot = null
    if (this.notifying) return
    this.notifying = true
    queueMicrotask(() => {
      this.notifying = false
      for (const listener of this.listeners) listener()
    })
  }

  private takeSnapshot (): PlayerSnapshot {
    const v = this.video
    const buffered = spans(v.buffered)
    const range = buffered.find(([a, b]) => v.currentTime >= a - 0.5 && v.currentTime <= b)
    return {
      ih: this.ih,
      idx: this.idx,
      now: Date.now(),
      active: this.active,
      phase: this.phase,
      problem: this.problem,
      starting: this.starting,
      waitingAt: this.waitingAt,
      statusAt: this.statusAt,
      slowSamples: this.slowSamples,
      offline: this.offline,
      decision: this.decision,
      info: this.info,
      torrent: this.torrent,
      file: this.file,
      next: this.next,
      previous: this.previous,
      isAudio: this.isAudio,
      audio: this.audio,
      subtitleOptions: this.subtitleChoices,
      subtitles: this.subtitles,
      status: this.status,
      download: this.rates.length ? median(this.rates) : null,
      deferredSeek: this.deferredSeek,
      history: this.history,
      remux: this.remux?.stats() ?? null,
      overlay: this.overlay,
      resumed: this.resumed,
      growingEnd: this.growingEnd(),
      media: {
        position: this.position(),
        duration: this.duration(),
        ahead: range ? range[1] - v.currentTime : 0,
        buffered,
        paused: v.paused,
        readyState: v.readyState,
        rate: v.playbackRate,
        volume: v.volume,
        muted: v.muted,
        pip: typeof document !== 'undefined' && !!document.pictureInPictureElement,
        pipAllowed: typeof document !== 'undefined' && document.pictureInPictureEnabled && 'disablePictureInPicture' in v && !v.disablePictureInPicture,
      },
    }
  }

  // Lifetime ------------------------------------------------------------------

  /** Starts (or, after suspend(), restarts) this page activation: title, probe, playback and status polling. */
  activate (): void {
    if (this.active || this.events.signal.aborted) return
    if (this.activation.signal.aborted) {
      this.tab = newTab() // a restored activation is a new tab to the server
      this.activation = new AbortController()
    }
    this.active = true
    this.changed()
    this.tick().catch(console.error)
    if (!this.file) this.loadTitle().catch(console.error)
    // A restored page the viewer had paused stays stopped
    if (!this.stopped) {
      if (this.info) this.start(this.resumeAt).catch(console.error)
      else this.loadInfo().catch(console.error)
    }
    this.pollStatus().catch(console.error)
  }

  /** Leaves the page (pagehide, or the view going away): saves progress, stops all work and closes the server session. */
  suspend (): void {
    if (!this.active) return
    if (this.grace) this.stop() // a page restored from the back/forward cache stays paused
    this.persistProgress(true)
    this.endResumed()
    this.resumeAt = this.position()
    this.active = false
    this.activation.abort()
    this.teardown()
    this.deps.beacon(`/api/play/tab/${this.tab}`)
    this.decision = null
    this.changed()
  }

  /** suspend(), and for good: the controller can't be activated again. */
  dispose (): void {
    this.suspend()
    this.events.abort()
    this.listeners.clear()
    this.mediaActions({ play: null, pause: null, seekbackward: null, seekforward: null, previoustrack: null, nexttrack: null })
    if (this.isAudio) try { this.deps.mediaSession?.setPositionState?.() } catch {}
    if (this.subTrack) this.subTrack.mode = 'disabled'
  }

  private listen (): void {
    const on = (type: string, handler: () => void): void => { this.video.addEventListener(type, handler, { signal: this.events.signal }) }
    const update = (): void => { this.changed() }
    on('timeupdate', () => {
      // Kept for a player that loses its stream, and with it the element's own position
      if (this.decision && this.video.readyState > 0 && !this.deferredSeek) this.pendingPosition = this.video.currentTime
      this.persistProgress()
      this.prefetchNext()
      if (this.standstill && this.phase === 'buffering' && !this.video.paused && !this.video.seeking && this.video.readyState >= 3 && this.video.currentTime !== this.moved.to) {
        this.stalled = this.standstill = false
        this.setPhase('playing')
      }
      this.changed()
    })
    on('progress', update)
    on('durationchange', () => { this.publishPosition(); this.changed() })
    on('play', () => {
      // Resumed within the grace, here or from picture in picture or the system's media controls. The event
      // arrives late, so a video paused again in the meantime keeps its countdown.
      if (this.grace && !this.video.paused) this.setPhase('buffering')
      this.changed()
    })
    on('enterpictureinpicture', update)
    on('leavepictureinpicture', update)
    on('pause', () => {
      this.persistProgress(true)
      // Also pauses the viewer makes outside this page's controls: picture in picture, fullscreen, headphones
      if (this.video.readyState >= 2 && !this.video.ended && ['playing', 'buffering'].includes(this.phase)) this.pause()
      else this.changed()
    })
    on('seeked', () => { this.persistProgress(true); this.publishPosition(); this.changed() })
    on('ratechange', () => { this.slowSamples = 0; this.publishPosition(); this.changed() })
    on('waiting', () => {
      if (!this.decision || ['paused', 'error', 'idle'].includes(this.phase)) return
      this.stalled = this.stallSeen = true
      this.setPhase('buffering')
    })
    on('playing', () => {
      // A late event from before a pause must not call off the pause's countdown
      if (this.activation.signal.aborted || this.phase === 'error' || this.video.paused) return
      this.starting = ''
      this.stalled = this.standstill = false
      this.moved = { to: this.video.currentTime, at: Date.now() }
      this.played = true
      this.persistProgress(true)
      this.publishPosition()
      this.problem = null
      if (this.resumed !== null) this.resumedTimer ??= setTimeout(() => { this.endResumed() }, RESUMED_MS)
      this.setPhase('playing')
    })
    on('error', () => {
      // hls.js handles and reports its own failures; without a decision there is nothing loaded to fail
      if (!this.decision || this.hls) return
      const { code, message } = this.video.error ?? {}
      const reason = message ? `${message} (media error ${code})` : `Media error ${code}`
      const problem: PlaybackProblem = this.decision.mode === 'browser-remux'
        ? { title: 'Playback stopped', description: reason, actions: ['retry'] }
        : { title: isLocal(this.decision) ? 'Playback stopped' : 'This browser rejected the stream', description: reason, actions: ['retry', 'release'], step: 'browser' }
      // Media that can't be decoded arrived; anything else may be the server gone
      if (code === 3 && !this.offline) return this.failWith(problem)
      this.loseStream(problem, code === 2)
    })
    on('ended', () => {
      // On a shared element, an end before this track is loaded is not its own
      if (this.isAudio && !this.decision) return
      this.persistProgress(true, true)
      this.setPhase('idle')
      if (!this.isAudio) this.countdownToNext()
      else if (this.next && !this.activation.signal.aborted) this.goTo(this.next)
    })
    on('volumechange', () => {
      if (!this.video.muted && this.overlay?.kind === 'notice') this.overlay = null
      this.changed()
    })
  }

  /** A new snapshot every second, so waiting times and the browser remux's progress stay current. */
  private async tick (): Promise<void> {
    const signal = this.activation.signal
    while (!signal.aborted) {
      this.noticeStandstill()
      this.changed()
      try { await sleep(1000, signal) } catch { return }
    }
  }

  /** WebKit can run out of video without a `waiting` event, or with a `playing` one right after it, and then stand still. */
  private noticeStandstill (): void {
    const { currentTime, paused, ended, seeking } = this.video
    const now = Date.now()
    if (this.phase !== 'playing' || paused || ended || seeking || currentTime !== this.moved.to) {
      if (!this.standstill) this.moved = { to: currentTime, at: now }
      return
    }
    if (now - this.moved.at < STANDSTILL_MS) return
    this.stalled = this.stallSeen = this.standstill = true
    this.setPhase('buffering')
    this.waitingAt = this.moved.at
  }

  // State helpers ---------------------------------------------------------------

  private setPhase (phase: PlaybackPhase): void {
    if (phase !== 'paused') this.endGrace()
    const settled = ['playing', 'paused', 'idle', 'error']
    if (!settled.includes(phase) && settled.includes(this.phase)) this.waitingAt = Date.now()
    this.phase = phase
    this.changed()
  }

  private fail (title: string, description: string, actions: PlaybackAction[] = ['retry'], step?: PlaybackStepId): void {
    this.failWith({ title, description, actions, ...(step ? { step } : {}) })
  }

  private failWith (problem: PlaybackProblem): void {
    this.lost = null
    this.problem = problem
    this.setPhase('error')
  }

  /** The browser stopped receiving the stream, for certain over the network or possibly (`network` false). What it has buffered plays on; the next status poll decides the rest. */
  private loseStream (problem: PlaybackProblem, network: boolean): void {
    if (this.phase === 'error') return
    this.lost = { problem, network, at: Date.now() }
    if (this.video.error && this.phase !== 'paused') this.setPhase('buffering')
    this.wakePoll()
  }

  private setOffline (offline: boolean): void {
    if (offline) {
      this.reconnectedAt = 0
      this.wasOffline = true
    }
    if (offline === this.offline) return
    this.offline = offline
    if (!offline) this.backAt = Date.now()
    this.changed()
  }

  /** Repeats `request` while the server can't be reached. */
  private async whenReachable<T> (request: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (;;) {
      try {
        const result = await request()
        this.setOffline(false)
        return result
      } catch (err) {
        if (signal.aborted || !unreachable(err)) throw err
        this.setOffline(true)
        await sleep(RECONNECT_MS, signal)
      }
    }
  }

  /**
   * After a status answer: a stream that was lost, because the server restarted or the connection dropped, is replaced
   * by a new one from the same position, once the browser has played what it still had.
   */
  private reconnect (st: TorrentStatus, askedAt: number): void {
    const { decision, lost } = this
    if (!decision || !['playing', 'buffering', 'playlist'].includes(this.phase)) return
    // An answer from before the stream was lost says nothing about it
    if (lost && askedAt < lost.at) return
    const gone = !!decision.session && !st.session
    // Some browsers say nothing and wait for ever on a connection that broke: a wait the server's return didn't end
    const stuck = this.wasOffline && this.stalled && this.waitingAt <= this.backAt && Date.now() - this.backAt >= STUCK_MS
    if (!lost && !gone && !stuck) return
    const explained = gone || this.wasOffline || lost?.network
    if (!explained || st.session?.failed || (this.reconnectedAt && Date.now() - this.reconnectedAt < RECONNECT_AGAIN_MS)) {
      if (lost) this.failWith(lost.problem)
      return
    }
    if (!this.video.error && this.bufferedAhead() > RECONNECT_BUFFER_S) return
    this.reconnectedAt = Date.now()
    this.start(this.deferredSeek || this.position(), 'Reconnecting…', this.phase !== 'playing').catch(console.error)
  }

  private setOverlay (overlay: Overlay | null): void {
    this.overlay = overlay
    this.changed()
  }

  /** A card that waits for an answer owns the stage, so the playback status steps aside. */
  private ask (overlay: Overlay): void {
    this.overlay = overlay
    this.setPhase('idle')
  }

  /** A file number this torrent doesn't have: retrying can't help. */
  private missingFile (err: Failure): void {
    this.ask({ kind: 'missing', message: err.message })
  }

  private position (): number {
    return this.decision && this.video.readyState > 0 ? this.video.currentTime : this.pendingPosition
  }

  /**
   * The whole file's duration, else the media's own: every mode plays on the file's timeline, and a growing playlist
   * of a file with no known duration is as long as it has been converted.
   */
  private duration (): number {
    if (this.isAudio) {
      if (this.decision && Number.isFinite(this.video.duration) && this.video.duration > 0) this.heardDuration = this.video.duration
      if (this.heardDuration) return this.heardDuration
    }
    return this.decision?.duration || this.info?.duration || (this.decision && Number.isFinite(this.video.duration) ? this.video.duration : 0)
  }

  /**
   * A growing HLS playlist (no keyframe index) can be seeked only as far as the server has converted; null for other
   * files. The browser's seekable range lags the server and isn't kept for a live playlist that has since ended.
   */
  private growingEnd (): number | null {
    const d = this.decision
    if ((d?.mode !== 'remux' && d?.mode !== 'transcode') || !d.growing) return null
    return Math.max(sessionStatus({ decision: d, status: this.status })?.ready.at(-1)?.[1] ?? 0, spans(this.video.seekable).at(-1)?.[1] ?? 0)
  }

  private bufferedAhead (): number {
    const now = this.video.currentTime
    const range = spans(this.video.buffered).find(([a, b]) => now >= a - 0.5 && now <= b)
    return range ? range[1] - now : 0
  }

  private persistProgress (force = false, ended = false): void {
    // A growing playlist plays from the start until it reaches the resume position
    if (!this.decision || this.video.readyState < 2 || this.deferredSeek) return
    const position = this.position()
    if (position >= this.resumePoint) this.resumePoint = 0
    else if (position >= this.resumePoint - REWIND_S - 2) return
    const now = Date.now()
    if (!force && now - this.lastProgressSave < SAVE_EVERY_MS) return
    // A growing HLS playlist's local duration is not the whole file duration.
    const total = this.isAudio ? this.duration() || null : this.decision.duration ?? (isLocal(this.decision) ? this.video.duration : null)
    const entry = progressEntry(position, total, { ended })
    if (entry) {
      this.saveProgress(entry)
      this.lastProgressSave = now
    }
  }

  /** Tells the server, unless nothing changed: a tab left idle must not undo what another device saved since. */
  private saveProgress (entry: ProgressUpdate): void {
    const key = progressSignature(entry)
    if (!this.progressKnown || key === this.savedProgress) return
    this.savedProgress = key
    this.deps.history.save(this.ih, this.idx, entry).catch(console.error)
  }

  private mediaActions (handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler | null>>): void {
    for (const [action, handler] of Object.entries(handlers)) {
      try { this.deps.mediaSession?.setActionHandler(action as MediaSessionAction, handler) } catch {} // older browsers lack some actions
    }
  }

  private speedKey (): string {
    return this.isAudio ? PREF.audioSpeed : PREF.speed
  }

  /** Lets the system's media controls draw the track's timeline. */
  private publishPosition (): void {
    if (!this.isAudio || !this.decision) return
    const duration = this.duration()
    const position = this.position()
    if (!(duration > 0) || !Number.isFinite(position) || !this.video.playbackRate) return
    try { this.deps.mediaSession?.setPositionState?.({ duration, position: Math.max(0, Math.min(position, duration)), playbackRate: this.video.playbackRate }) } catch {}
  }

  private prefetchNext (): void {
    const { video, next } = this
    if (!this.isAudio || this.prefetched || !next || !this.decision || video.paused || this.activation.signal.aborted) return
    if (!(video.duration - video.currentTime < PREFETCH_S)) return
    this.prefetched = true
    this.deps.api(`/api/probe/${this.ih}/${next.idx}`, { signal: this.activation.signal }).catch(() => {})
  }

  private updateMetadata (): void {
    const { file, torrent } = this
    if (!this.deps.mediaSession || !file || !torrent) return
    if (this.isAudio) {
      const tags = this.info?.tags
      this.deps.mediaSession.metadata = new MediaMetadata({
        title: tags?.title || trackName(file),
        artist: tags?.artist || tags?.albumArtist || '',
        album: tags?.album || torrent.name,
        artwork: this.artwork ? [{ src: this.artwork }] : [],
      })
      return
    }
    const ep = episodeLabel(file)
    const name = baseName(file.name)
    this.deps.mediaSession.metadata = new MediaMetadata({ title: ep ? `${ep} · ${name}` : name, artist: ep, album: torrent.name })
  }

  /** The cover the page found, for the system's media controls. */
  setArtwork (url: string): void {
    if (this.events.signal.aborted) return
    this.artwork = url
    this.updateMetadata()
  }

  // Loading ---------------------------------------------------------------------

  /** The torrent's name and file list: the file's title, and the next episode. */
  private async loadTitle (): Promise<void> {
    const signal = this.activation.signal
    const t = await this.deps.api<TorrentInfo>(`/api/torrents/${this.ih}`, { signal }).catch(() => null)
    if (signal.aborted || !t) return
    this.applyTorrent(t)
  }

  private applyTorrent (t: TorrentInfo): void {
    this.torrent = t
    this.file = t.files.find(x => x.idx === this.idx) ?? null
    if (this.file) {
      // The file list is sorted by season and episode, or by path for tracks, so the neighbours are the entries around it
      const list = t.files.filter(f => this.isAudio ? f.isAudio : f.isVideo)
      const at = list.findIndex(f => f.idx === this.idx)
      this.next = list[at + 1] ?? null
      this.previous = this.isAudio ? list[at - 1] ?? null : null
      this.updateMetadata()
      if (this.isAudio) this.mediaActions({ previoustrack: () => { this.playPrevious() } })
      this.mediaActions({ nexttrack: this.next ? () => { this.playNext() } : null })
    }
    this.changed()
  }

  private async loadInfo (): Promise<void> {
    const signal = AbortSignal.any([this.activation.signal, this.halt.signal])
    let probe: ProbeResult
    let progress: ProgressEntry | null | undefined // undefined: it couldn't be read
    try {
      const reading = this.deps.history.progress(this.ih, signal).then(files => files[this.idx] ?? null, () => undefined)
      probe = await this.whenReachable(() => this.deps.api<ProbeResult>(`/api/probe/${this.ih}/${this.idx}`, { signal }), signal)
      progress = await reading
      if (signal.aborted) return
      this.info = probe
      if (this.isAudio) this.updateMetadata()
    } catch (error) {
      if (signal.aborted) return
      const err = error as Failure
      if (err.status === 404) return this.missingFile(err)
      return this.fail('Could not read the file', err.message, ['retry'])
    }
    // The remembered audio language picks the track, else track 1
    this.audio = pickByLanguage(probe.audio, recall(PREF.audio) as string | null)?.index ?? 0
    this.subtitleChoices = this.subTrack ? subtitleOptions(probe) : []
    // The remembered subtitle language turns subtitles on for this file when it has that language
    this.subtitles = this.lastSubtitles = preferredSubtitle(this.subtitleChoices, recall(PREF.subtitles))
    this.progressKnown = progress !== undefined
    this.savedProgress = progress ? progressSignature(progress) : ''
    // For audio the saved duration came from the browser, which is more reliable than the probe
    const saved = this.fresh ? 0 : this.isAudio ? resumePosition(progress, progress?.duration ?? probe.duration, { audio: true }) : resumePosition(progress, probe.duration)
    // Resumes at once, a little earlier so the viewer picks up the thread; Start over stays offered for a while
    this.resumePoint = saved
    this.resumed = saved || null
    this.start(Math.max(0, saved - REWIND_S)).catch(console.error)
    this.changed()
  }

  /** Every 2 s: keeps the ffmpeg session alive, feeds the seek bar and details, and notices when ffmpeg can't keep up. */
  private async pollStatus (): Promise<void> {
    const signal = this.activation.signal
    while (!signal.aborted) {
      const session = this.decision?.session
      const attempt = this.attempt
      const wake = new AbortController()
      this.wakePoll = () => { wake.abort() } // also while this poll is under way: its answer may be out of date
      // About the next ten seconds of video: the stretch whose arrival a wait on the download is measured by
      const duration = this.isAudio ? this.duration() : this.decision?.duration || this.info?.duration
      const need = this.file && duration ? Math.ceil(this.file.size / duration * 10 * this.video.playbackRate) : 0
      const q = new URLSearchParams({ idx: String(this.idx), session: session ?? '', pos: String(this.video.currentTime), tab: this.tab, ...(need ? { need: String(need) } : {}) })
      const askedAt = Date.now()
      let failed = false
      const st = await this.deps.api<TorrentStatus>(`/api/torrents/${this.ih}/status?${q}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]) })
        .catch((err: unknown) => { failed = unreachable(err); return null })
      if (signal.aborted) return
      if (st || failed) this.setOffline(failed)
      // A poll that started before a restart describes the previous session
      if (st && attempt === this.attempt && this.decision?.session === session) {
        this.applyStatus(st)
        this.reconnect(st, askedAt)
      } else if (!st) this.slowSamples = 0
      this.changed()
      try { await sleep(failed ? RECONNECT_MS : 2000, AbortSignal.any([signal, wake.signal])) } catch { if (signal.aborted) return }
    }
  }

  private applyStatus (st: TorrentStatus): void {
    this.status = st
    this.statusAt = Date.now()
    if (st.loaded) this.rates = [...this.rates, st.downloadSpeed].slice(-RATE_SAMPLES)
    const s = st.session
    // A conversion waiting for the download isn't slow
    this.slowSamples = st.loaded && !st.wait && s?.running && !s.paused && s.speed != null && s.speed < this.video.playbackRate ? this.slowSamples + 1 : 0
    if (s && this.decision) this.decision.complete = !s.running
    if (st.loaded && this.decision) {
      const history = [...this.history]
      record(history, {
        download: st.downloadSpeed,
        peers: st.peers.length,
        speed: s?.speed ?? null,
        fps: s?.fps ?? null,
        cpu: s?.cpu ?? null,
        paused: !!s?.paused,
        ahead: s ? Math.max(0, s.readyUntil - this.video.currentTime) : null,
        buffer: this.bufferedAhead(),
        stall: this.stalled || this.stallSeen ? explainPlayback(playbackSignals(this.takeSnapshot()))?.wait ?? 'unknown' : null,
      })
      this.history = history
      this.stallSeen = false
    }
    if (this.deferredSeek && (this.growingEnd() ?? 0) > this.deferredSeek + 1) {
      this.video.currentTime = this.deferredSeek
      this.deferredSeek = 0
      this.overlay = null
    }
  }

  // Playback ----------------------------------------------------------------------

  private teardown (): void {
    this.endGrace()
    this.played = false
    this.attempt?.abort()
    this.subtitleLife?.abort()
    this.cancelNext()
    this.hls?.destroy()
    this.hls = null
    this.remux?.dispose()
    this.remux = null
    if (this.decision?.session) this.deps.beacon(`/api/play/${this.decision.session}`)
    this.video.removeAttribute('src')
    this.video.load()
  }

  /**
   * Asks the server how to play from `at` seconds and loads the result.
   * `message` is what the spinner says until the video plays again, such as "Switching audio…".
   * `waiting` keeps counting the wait the viewer is already in.
   */
  private async start (at = 0, message = '', waiting = false): Promise<void> {
    if (!this.active) return
    const video = this.video
    this.stopped = false
    this.pendingPosition = at
    this.starting = message
    this.teardown()
    const attempt = this.attempt = new AbortController()
    const signal = attempt.signal
    const current = (): boolean => !signal.aborted
    const tab = this.tab
    const requestSignal = AbortSignal.any([this.activation.signal, this.halt.signal])
    this.decision = null
    this.status = null
    this.statusAt = 0
    this.slowSamples = 0
    this.problem = null
    this.lost = null
    this.wasOffline = false
    if (!waiting) this.waitingAt = Date.now()
    this.standstill = false
    this.overlay = null
    this.setPhase('starting')
    const { ih, idx, audio } = this
    let decision: Current
    try {
      const result = await this.requestPlayback(async () => {
        if (!current()) return null
        // Not cancelled by a newer attempt: playback requests change server state, so they finish in order
        const result = await this.whenReachable(() => this.deps.api<PlaybackDecision>('/api/play', { json: { ih, idx, audio, start: at, caps: this.deps.caps, browserRemux: this.deps.browserRemux, tab }, signal: requestSignal }), AbortSignal.any([requestSignal, signal]))
        if (!current()) {
          if (result.session) this.deps.beacon(`/api/play/${result.session}`)
          return null
        }
        return result
      })
      if (!current() || !result) return
      decision = this.decision = result
      this.status = null // discard polls from before this session existed
      this.statusAt = 0
    } catch (error) {
      if (!current()) return
      const err = error as Failure
      this.decision = null
      if (err.status === 404) return this.missingFile(err)
      return this.fail(err.status === 422 ? `This browser cannot play this ${this.isAudio ? 'file' : 'video'}` : 'Playback could not start', err.message,
        err.status === 422 ? ['release'] : ['retry'])
    }
    this.changed()

    const handlePlayError = (err: unknown): void => {
      if (!current() || this.phase === 'error' || this.lost) return // the media error already said why
      if (!(err instanceof Error) || err.name !== 'NotAllowedError') return this.fail('Playback could not start', errorMessage(err))
      // Muted music is no use to anyone, so audio waits for Play
      if (this.isAudio) return this.setPhase('blocked')
      // Browsers may block autoplay with sound until the page has been clicked; start muted then
      video.muted = true
      this.autoMuted = true
      video.play().then(() => { if (current()) this.setOverlay({ kind: 'notice', text: 'Muted: autoplay with sound was blocked. Click the video or press M to unmute.' }) },
        (err: unknown) => {
          if (!current()) return
          if (err instanceof Error && err.name === 'NotAllowedError') this.setPhase('blocked')
          else this.fail('Playback could not start', errorMessage(err))
        })
    }

    let play = true
    if (decision.mode === 'direct') {
      video.src = decision.url
      if (at) video.currentTime = at
    } else if (decision.mode === 'browser-remux') {
      this.setPhase('playlist')
      try {
        const started = await this.deps.startBrowserRemux(video as HTMLVideoElement, { url: decision.url, audio: decision.audio, duration: decision.duration, start: at, onError: (title, detail) => { if (current()) this.loseStream({ title, description: detail, actions: ['retry', 'server'] }, false) } })
        if (!current()) { started.dispose(); return }
        this.remux = started
      } catch (err) {
        if (current()) this.fail('This browser could not repackage the file', errorMessage(err), ['server', 'release'])
        return
      }
      if (at) video.currentTime = at
    } else {
      // The playlist covers the whole file, except a growing one, which starts at the beginning
      const from = decision.growing ? 0 : at
      this.deferredSeek = decision.growing ? at : 0
      if (this.deferredSeek) this.overlay = { kind: 'notice', text: `This file is converted from the start. Playback jumps to ${clock(at)} when conversion gets there.` }
      this.setPhase('playlist')
      // Safari plays HLS (and HEVC) natively; other browsers use hls.js
      const native = !!video.canPlayType('application/vnd.apple.mpegurl') && navigator.vendor.includes('Apple')
      const HlsPlayer = native ? null : await this.deps.loadHls()
      if (!current()) return
      if (!HlsPlayer?.isSupported()) {
        video.src = decision.url
        // The playlist names the start (EXT-X-START); seek only if the browser didn't follow it
        if (from) video.addEventListener('loadedmetadata', () => { if (current() && Math.abs(video.currentTime - from) > 1) video.currentTime = from }, { once: true, signal })
      } else {
        // hls.js only attaches a media source after it has parsed the manifest, so
        // calling play() synchronously here can be lost on slower or incomplete streams.
        play = false
        // A segment the server hasn't converted yet answers once it has, which can take a while on a slow torrent
        const patient = { maxTimeToFirstByteMs: 120_000, maxLoadTimeMs: 300_000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 } }
        const player = this.hls = new HlsPlayer({ startPosition: from, maxBufferLength: 60, fragLoadPolicy: { default: patient } })
        player.on(HlsPlayer.Events.ERROR, (_, data) => {
          if (!current() || !data.fatal) return
          const problem: PlaybackProblem = { title: 'Playback stopped', description: `Playback error: ${data.details}`, actions: ['retry'] }
          if (data.type === HlsPlayer.ErrorTypes.NETWORK_ERROR) this.loseStream(problem, true)
          else this.failWith(problem)
        })
        player.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
          if (current()) video.play().catch(handlePlayError)
        })
        player.loadSource(decision.url)
        player.attachMedia(video)
      }
    }
    this.changed()
    if (play) video.play().catch(handlePlayError)
    this.loadSubtitles().catch(console.error)
  }

  /** At the end of a video: play the next one after 10 s unless cancelled. */
  private countdownToNext (): void {
    this.cancelNext()
    const upcoming = this.next
    if (!upcoming || this.activation.signal.aborted) return
    const target = urls.player(this.ih, upcoming.idx)
    let left = 10
    const show = (): void => { this.ask({ kind: 'countdown', next: upcoming, left }) }
    const timer = setInterval(() => {
      if (--left <= 0) { cancel(); this.navigate(target) } else show()
    }, 1000)
    const cancel = (): void => {
      clearInterval(timer)
      this.video.removeEventListener('play', cancel)
      this.cancelNext = () => {}
      this.setOverlay(null)
    }
    this.cancelNext = cancel
    show()
    this.video.addEventListener('play', cancel, { once: true })
  }

  // Subtitles share one text track; all cues are on the file's timeline.
  private async loadSubtitles (): Promise<void> {
    const track = this.subTrack
    if (!track) return
    this.subtitleLife?.abort()
    const signal = (this.subtitleLife = new AbortController()).signal
    for (const cue of [...(track.cues ?? [])]) track.removeCue(cue)
    const choice = this.subtitles
    track.mode = choice ? 'showing' : 'hidden'
    const session = this.decision
    if (!choice || !session || this.attempt?.signal.aborted) return
    const [kind, n] = choice.split(':')
    let url: string | undefined
    if (kind === 'file') {
      url = `/subs/${this.ih}/${n}/file.vtt`
    } else if (session.mode === 'direct') {
      url = `/subs/${this.ih}/${this.idx}/${n}.vtt`
      this.setOverlay({ kind: 'busy', text: 'Extracting subtitles (needs the whole file downloaded)…' })
    } else if (session.mode === 'browser-remux') {
      return this.setOverlay({ kind: 'warn', text: 'Embedded subtitles need ffmpeg on the server; add an .srt file to the torrent folder.' })
    } else {
      url = session.subtitles.find(s => s.index === Number(n))?.url
    }
    if (!url) return
    const added = new Set<string>()
    // Session subtitles grow as ffmpeg converts more of the file, wherever it is asked to, so keep polling
    const live = url.startsWith('/hls/')
    for (;;) {
      const res = await this.deps.fetch(url, { cache: 'no-store', signal }).catch(() => null)
      if (signal.aborted) return
      const growing = live && !session.complete
      if (res?.ok) {
        let text
        try { text = await res.text() } catch {
          if (!signal.aborted) this.setOverlay({ kind: 'warn', text: 'Subtitle response was interrupted. Select the track again to retry.' })
          return
        }
        if (signal.aborted) return
        const cues = parseVtt(text)
        const ready = growing ? cues.slice(0, -1) : cues // the last cue may be half-written
        // Each ffmpeg run writes the cues of the part it converts, so the same cue can arrive twice
        for (const c of ready) {
          const key = `${c.from}|${c.to}|${c.text}`
          if (added.has(key)) continue
          added.add(key)
          track.addCue(new VTTCue(c.from, c.to, c.text))
        }
        if (url.startsWith('/subs/')) this.setOverlay(null)
      } else if (!live) {
        const body = await res?.json().catch(() => null) as { error?: string } | null | undefined
        return this.setOverlay({ kind: 'warn', text: `Subtitles failed: ${body?.error || 'unknown error'}` })
      }
      if (!live) return
      try { await sleep(10_000, signal) } catch { return }
    }
  }

  // Commands ------------------------------------------------------------------------

  /** Plays from `at` seconds, such as the answer to the resume question. */
  playFrom (at: number): void {
    this.start(at).catch(console.error)
  }

  private endResumed (): void {
    clearTimeout(this.resumedTimer)
    this.resumedTimer = undefined
    if (this.resumed === null) return
    this.resumed = null
    this.changed()
  }

  /** Forgets the saved position and plays from the beginning. */
  startOver (): void {
    this.endResumed()
    this.resumePoint = 0
    const entry = progressEntry(0, this.isAudio ? this.duration() : this.info?.duration)
    if (entry) this.saveProgress(entry)
    this.playFrom(0)
  }

  /**
   * The "Convert on the server" action: this browser stops converting (and remembers that), and the server's Node remux
   * plays the file instead. Only offered where the page was converting, which means the server has no ffmpeg.
   */
  convertOnServer (): void {
    setPreference(PREFERENCE.browserConvert, false)
    this.deps.browserRemux = false
    this.retry()
  }

  /** The "Try again" action: the probe again if it failed, else playback from where it was. */
  retry (): void {
    if (this.info) return this.playFrom(this.position())
    this.stopped = false
    this.problem = null
    this.waitingAt = Date.now()
    this.setPhase('loading')
    this.loadInfo().catch(console.error)
  }

  private endGrace (): void {
    clearTimeout(this.grace)
    this.grace = undefined
  }

  /** Releases the playback a minute from now, unless it resumes first. */
  private startGrace (): void {
    this.endGrace()
    this.grace = setTimeout(() => { this.stop() }, PAUSE_GRACE_MS)
  }

  /**
   * Pause: a video that has been playing stays loaded for a minute, so Play carries on at once, and is then
   * released. A start still being waited for is called off straight away.
   */
  pause (): void {
    if (!this.active || this.stopped) return
    if (!this.played || !['playing', 'buffering', 'paused'].includes(this.phase)) return this.stop()
    this.persistProgress(true)
    this.stalled = this.standstill = false
    this.setPhase('paused')
    this.startGrace()
    this.video.pause()
  }

  /**
   * Releases everything made for this playback — the server session and its ffmpeg, the browser's own
   * requests and repackaging, and with them the torrent download. Play starts again from the same position.
   */
  stop (): void {
    if (!this.active || this.stopped) return
    this.persistProgress(true)
    this.pendingPosition = this.deferredSeek || this.position()
    this.stopped = true
    this.rates = []
    this.halt.abort()
    this.halt = new AbortController()
    this.teardown()
    // A playback request the server hasn't answered yet must not start a session afterwards
    this.deps.beacon(`/api/play/tab/${this.tab}`)
    this.tab = newTab()
    this.decision = null
    this.overlay = null
    this.problem = null
    this.lost = null
    this.starting = ''
    this.deferredSeek = 0
    this.slowSamples = 0
    this.stalled = this.stallSeen = this.standstill = false
    this.setPhase('paused')
  }

  togglePlay (): void {
    const snapshot = this.getSnapshot()
    if (nothingToPlay(snapshot)) return
    if (this.stopped) return this.info ? this.playFrom(this.pendingPosition) : this.retry()
    if (playRequested(snapshot)) return this.pause()
    // The stream was lost during the pause, and the browser won't play an element that failed
    if (this.lost && this.video.error) return this.playFrom(this.position())
    if (this.phase === 'blocked') this.setPhase('buffering')
    this.video.play().catch((err: unknown) => {
      if (this.activation.signal.aborted) return
      if (err instanceof Error && err.name === 'NotAllowedError') this.setPhase('blocked')
      else this.fail('Playback could not start', errorMessage(err))
    })
  }

  /** A click on a video the autoplay fallback muted unmutes it instead of pausing. True if it did. */
  unmuteAutoplay (): boolean {
    if (!this.autoMuted || !this.video.muted) return false
    this.video.muted = false
    this.autoMuted = false
    return true
  }

  /** Jumps to `t`; the server, or a browser remux, converts from there if it must. */
  seek (t: number): void {
    const at = Math.max(0, Math.min(t, (this.duration() || Infinity) - 1))
    this.resumePoint = 0 // the viewer chose another place
    this.endResumed()
    // While stopped, a seek only moves where Play will start
    if (this.stopped) {
      this.pendingPosition = at
      const entry = progressEntry(at, this.isAudio ? this.duration() : this.info?.duration)
      if (entry) this.saveProgress(entry)
      return this.changed()
    }
    if (!this.decision) return
    this.deferredSeek = 0
    if (this.grace) this.startGrace() // still in use
    this.video.currentTime = seekTarget(at, this.growingEnd())
  }

  seekBy (seconds: number): void {
    this.seek(this.position() + seconds)
  }

  /** Switching audio restarts the session at the current position with the other track. */
  setAudio (index: number): void {
    if (index === this.audio) return
    this.audio = index
    remember(PREF.audio, this.info?.audio[index]?.language ?? null)
    if (this.grace) this.stop() // the loaded session has the other track; Play makes a new one
    if (this.stopped) return this.changed()
    this.start(this.position(), 'Switching audio…').catch(console.error)
  }

  /** Turns subtitles on with `choice`, or off with ''. Remembers the language for the next file unless `save` is false. */
  setSubtitles (choice: string, save = true): void {
    if (!this.subTrack) return
    this.subtitles = choice
    const option = this.subtitleChoices.find(o => o.value === choice)
    if (choice) this.lastSubtitles = choice
    if (save) remember(PREF.subtitles, !choice ? 'off' : option?.language || 'any')
    this.changed()
    this.loadSubtitles().catch(console.error)
  }

  /** C: subtitles off, or back on with the last track used (the first text track if none was). */
  toggleSubtitles (): void {
    if (this.subtitles) return this.setSubtitles('')
    const choice = this.lastSubtitles || this.subtitleChoices.find(o => !o.disabled)?.value
    if (choice) this.setSubtitles(choice)
  }

  setSpeed (rate: number, save = true): void {
    this.video.defaultPlaybackRate = this.video.playbackRate = rate // the default survives loading a new session
    if (save) remember(this.speedKey(), rate)
    this.slowSamples = 0
    this.changed()
  }

  /** < and >: one step slower or faster, said briefly on the video. */
  stepSpeed (direction: -1 | 1): void {
    const rate = steppedSpeed(this.video.playbackRate, direction)
    this.setSpeed(rate)
    const notice: Overlay = { kind: 'notice', text: `Speed ${speedLabel(rate)}` }
    this.setOverlay(notice)
    setTimeout(() => { if (this.overlay === notice) this.setOverlay(null) }, 1200)
  }

  /** Volume and mute are saved only when the viewer changes them, not by the autoplay fallback. */
  setVolume (value: number): void {
    const video = this.video
    video.volume = Math.max(0, Math.min(1, Math.round(value * 100) / 100))
    video.muted = video.volume === 0
    this.autoMuted = false
    remember(PREF.volume, video.volume)
    remember(PREF.muted, video.muted)
  }

  changeVolume (delta: number): void {
    this.setVolume((this.video.muted ? 0 : this.video.volume) + delta)
  }

  toggleMute (): void {
    const video = this.video
    if (video.muted && video.volume === 0) video.volume = 0.5
    video.muted = !video.muted
    this.autoMuted = false
    remember(PREF.muted, video.muted)
    remember(PREF.volume, video.volume)
  }

  togglePip (): void {
    if (!('requestPictureInPicture' in this.video)) return
    const video = this.video as HTMLVideoElement
    if (video.disablePictureInPicture && !document.pictureInPictureElement) return
    const action = document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture()
    action.catch((err: unknown) => { this.setOverlay({ kind: 'warn', text: `Picture in picture: ${errorMessage(err)}` }) })
  }

  playNext (): void {
    if (this.next) this.goTo(this.next)
  }

  /** Audio's Previous: restarts the track, or near its start plays the one before. */
  playPrevious (): void {
    if (!this.isAudio) return
    // A track that failed can't be restarted, so Previous leaves it
    const restart = this.position() > RESTART_AFTER_S && !nothingToPlay(this.getSnapshot())
    if (restart || !this.previous) return this.seek(0)
    this.goTo(this.previous)
  }

  private goTo (file: TorrentFileInfo): void {
    if (!this.isAudio) return this.navigate(urls.player(this.ih, file.idx))
    if (this.onTrack) return this.onTrack(file)
    this.navigate(urls.listen(this.ih, file.idx))
  }

  cancelCountdown (): void {
    this.cancelNext()
  }
}
