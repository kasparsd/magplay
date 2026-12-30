// Pure diagnosis of a playback wait: which step is being waited on, and the measurement that shows it. Playback is a
// chain (download, convert, browser), so one step is named, and only what was observed is claimed: low output speed
// doesn't prove an overloaded CPU, and only a read that is blocked on missing pieces makes the download the delay.
import type { PlaybackDecision, ReadWait, SessionStats, TorrentStatus } from '@magplay/api-contract'
import { formatBytes, formatClock, formatSpeed } from './format.ts'

export type PlaybackPhase = 'loading' | 'starting' | 'playlist' | 'buffering' | 'playing' | 'paused' | 'blocked' | 'idle' | 'error'
/** `server` turns off this device's own conversion and plays again with the server converting. */
export type PlaybackAction = 'release' | 'retry' | 'play' | 'server'
export interface PlaybackProblem {
  title: string
  description: string
  actions: PlaybackAction[]
  /** The step that failed, when the failure itself says which. */
  step?: PlaybackStepId
}
export interface PlaybackSignals {
  phase: PlaybackPhase
  decision: PlaybackDecision | null
  status: TorrentStatus | null
  statusAge: number
  waitingMs: number
  buffer: number
  position: number
  rate: number
  slowSamples: number
  problem: PlaybackProblem | null
  /** The server doesn't answer; the player keeps asking and carries on by itself. */
  offline?: boolean
  /** An audio file, so nothing is called video. */
  audio?: boolean
  /** The file's bytes and seconds, which give the download rate playback needs on average. */
  fileSize?: number
  duration?: number
  /** The torrent's download rate over the last few status polls, in bytes per second. */
  download?: number
  /** Where a seek past the end of a growing playlist will jump once conversion gets there. */
  deferredSeek?: number
  /** The in-page conversion's progress in browser-remux mode. */
  remux?: { ahead: number, speed: number | null, done: boolean }
}

export type PlaybackStepId = 'download' | 'convert' | 'browser'
export interface PlaybackStep {
  id: PlaybackStepId
  /** One short measurement or status; never empty, so the panel's lines don't come and go. */
  value: string
  /** `work` is waited on with nothing wrong, `slow` measured below what playback needs, `bad` unable to continue; '' claims nothing. */
  state: 'ok' | 'work' | 'slow' | 'bad' | ''
  /** Measured progress toward something that finishes, drawn in the step's bar. */
  progress?: { value: number, label: string }
}
export interface PlaybackExplanation {
  key: string
  kind: 'waiting' | 'warning' | 'error'
  title: string
  /** One short line saying what was measured. */
  evidence: string
  /** Always the whole chain, in order, so nothing moves as it fills in. */
  steps: PlaybackStep[]
  /** The step being waited on; null when the wait can't be placed. */
  wait: PlaybackStepId | null
  actions: PlaybackAction[]
  facts: Array<[string, string]>
}

/** A browser repackage that has taken this long to produce anything offers the server instead. */
const PREPARING_MS = 10_000
/** Telemetry older than this says nothing about the present. */
const STALE_MS = 6000
/** Under this, in bytes per second, connected peers aren't sending. */
const SILENT_RATE = 1000

const times = (value: number): string => `${value.toFixed(1)}×`

export function explainPlayback (input: PlaybackSignals): PlaybackExplanation | null {
  const { phase, decision, buffer, position, rate, slowSamples, waitingMs, problem, remux, duration } = input
  if (phase === 'idle' || phase === 'paused') return null
  const fresh = input.statusAge <= STALE_MS
  const status = fresh ? input.status : null
  const torrent = status?.loaded ? status : null
  const file = torrent?.file
  const complete = file?.progress === 1
  // A previous session's published segments say nothing about this one
  const session: SessionStats | null = decision?.session && status?.session?.id === decision.session ? status.session : null
  const local = decision?.mode === 'direct' || decision?.mode === 'browser-remux'
  const ahead = session ? Math.max(0, session.readyUntil - position) : 0
  const download = torrent ? input.download ?? torrent.downloadSpeed : null
  const need = input.fileSize && duration ? input.fileSize / duration * rate : null
  const delivery = session ? status?.delivery ?? null : null
  const slow = !!(session?.running && !session.paused && session.speed != null && session.speed < rate && slowSamples >= 3)
  /** The server has video the browser hasn't received, so neither downloading nor converting is the delay. */
  const undelivered = !!session && ahead - buffer > 1
  const percent = file ? complete ? 100 : Math.min(99, Math.floor(file.progress * 100)) : null
  // A read of the file that is stuck on missing pieces, while playback has nothing prepared to go on with
  const blocked: ReadWait | null = torrent?.wait && torrent.wait.forMs >= 1000 && !complete && (!decision || (local ? buffer < 1 : ahead < 1)) ? torrent.wait : null

  const formatCheck = input.audio ? 'Checking the audio format' : 'Checking the video format'
  const rateText = download == null ? '' : formatSpeed(download)
  const realTime = download != null && need ? `${times(download / need)} real time` : rateText

  /** Each step's own evidence, before any is marked as the one being waited on. */
  function chain (): PlaybackStep[] {
    const step = (id: PlaybackStepId, value: string, state: PlaybackStep['state'] = ''): PlaybackStep => ({ id, value, state })
    if (!fresh) return [step('download', 'unknown'), step('convert', 'unknown'), step('browser', 'unknown')]
    const keepsUp = !!(download != null && need && download >= need)
    const downloaded = !torrent
      ? step('download', 'unknown')
      : complete ? step('download', 'file complete', 'ok') : step('download', realTime, keepsUp || undelivered || ahead >= 1 ? 'ok' : '')
    let converted: PlaybackStep
    if (!decision) converted = step('convert', 'not started')
    else if (decision.mode === 'direct') converted = step('convert', 'not needed')
    else {
      const inBrowser = decision.mode === 'browser-remux'
      const speed = inBrowser ? remux?.speed : session?.paused ? null : session?.speed
      const ready = inBrowser ? remux?.ahead ?? 0 : ahead
      if (inBrowser && remux?.done) converted = step('convert', 'done', 'ok')
      else if (ready >= 1) converted = step('convert', `${Math.floor(ready)} s ahead`, 'ok')
      else converted = step('convert', speed != null ? `${times(speed)} real time` : 'working', speed != null && speed >= rate ? 'ok' : '')
    }
    return [downloaded, converted, step('browser', decision ? `${Math.max(0, Math.floor(buffer))} s ready` : 'not started')]
  }
  /** The chain with the step being waited on marked. */
  function waitingOn (id: PlaybackStepId, state: PlaybackStep['state'], over: Partial<PlaybackStep> = {}): Pick<PlaybackExplanation, 'steps' | 'wait'> {
    const steps = chain().map(step => {
      if (step.id === id) return { ...step, state, ...over }
      // A conversion without its input is waiting its turn
      return id === 'download' && step.id === 'convert' && decision && decision.mode !== 'direct' ? { ...step, state: '' as const, value: 'waits for data' } : step
    })
    return { steps, wait: id }
  }

  const facts: Array<[string, string]> = [
    ...(decision ? [['Playback mode', `${decision.mode}: ${decision.reason}`] as [string, string]] : []),
    ...(torrent ? [['Torrent', `${torrent.peers.length} connected peers · ${formatSpeed(torrent.downloadSpeed)} for the whole torrent`] as [string, string]] : []),
    ...(percent != null ? [['File on the server', `${percent}%`] as [string, string]] : []),
    ...(need ? [['Playback needs', `about ${formatSpeed(need)} on average`] as [string, string]] : []),
    ...(blocked ? [['Waiting for', `the next ${formatBytes(blocked.total)} of the file`] as [string, string]] : []),
    ...(session ? [['Prepared on the server', `${Math.floor(ahead)} s ahead of the playhead`] as [string, string]] : []),
    ...(decision ? [['Buffered in the browser', `${Math.max(0, Math.floor(buffer))} s`] as [string, string]] : []),
    ...(delivery != null ? [['Sent to this device', formatSpeed(delivery)] as [string, string]] : []),
    ...(rate !== 1 ? [['Playback speed', `${rate}×`] as [string, string]] : []),
    // Said only when the numbers above can't be current
    ...(!fresh || !input.status ? [['Server status', fresh ? 'Waiting for the first one' : 'Unavailable or out of date'] as [string, string]] : []),
    ...(session?.error ? [['Reported error', session.error] as [string, string]] : []),
    // The panel keeps this to one line, so it is repeated here in full
    ...(phase === 'error' && problem ? [['Reported error', problem.description] as [string, string]] : []),
  ]
  const result = (key: string, title: string, evidence: string, extra: Partial<Pick<PlaybackExplanation, 'kind' | 'steps' | 'wait' | 'actions'>> = {}): PlaybackExplanation =>
    ({ key, title, evidence, kind: 'waiting', steps: chain(), wait: null, actions: [], facts, ...extra })

  // Before the page's own error: a player that lost its stream fails because the conversion did
  if (session?.failed) return result('conversion-error', 'Video conversion stopped', 'The server couldn’t finish this file', { kind: 'error', ...waitingOn('convert', 'bad', { value: 'stopped' }), actions: ['retry', 'release'] })
  if (phase === 'error' && problem) {
    // A browser repackage that failed has stopped; the chain must not say it is still working
    const step = problem.step ?? (decision?.mode === 'browser-remux' ? 'convert' : null)
    const stopped = step ? waitingOn(step, 'bad', { value: 'stopped' }) : {}
    return result('error', problem.title, problem.description, { kind: 'error', ...stopped, actions: problem.actions })
  }
  if (phase === 'blocked') return result('autoplay', 'Press play to start', 'Your browser blocked automatic playback', { ...waitingOn('browser', '', { value: 'press play' }), actions: ['play'] })
  const converting = session?.speed != null ? `${session.speed.toFixed(1)} s of video converted per second${rate === 1 ? '' : ` · needs ${rate}`}` : ''
  // Not enough conversion speed while video is still playing is a small advisory, not a stall
  if (phase === 'playing') {
    return slow && ahead < 30 * rate && buffer < 30 * rate
      ? result('capacity', 'Conversion is falling behind', converting, { kind: 'warning' })
      : null
  }
  if (input.offline && waitingMs >= 1000) return result('offline', 'Reconnecting to the server', 'Playback continues when it answers')
  if (waitingMs < 1000) return result('brief', 'Preparing playback…', 'Starting')
  if (!fresh) return result('unknown', 'Playback is waiting', 'Status is unavailable. Checking again.')
  if (decision?.session && input.status && !input.status.session) {
    return result('session-lost', 'The playback session ended', 'The prepared stream is gone', { kind: 'error', ...waitingOn('convert', 'bad', { value: 'ended' }), actions: ['retry'] })
  }
  // While cached data is being checked, pieces on disk can look missing, so this comes before any claim about peers
  if (!decision && input.status?.preparation === 'loading-file') {
    return result('file', 'Loading the file', 'Checking the data on the server', waitingOn('download', 'work', { value: 'checking' }))
  }
  if (undelivered) {
    const sent = delivery == null ? '' : `${formatSpeed(delivery)} to this device`
    // A transcode's bitrate isn't the file's, so there is nothing to compare its delivery with
    if (delivery != null && need && decision?.mode !== 'transcode' && delivery < need) {
      return result('link-slow', 'Connection is too slow', `${sent} · needs ${formatSpeed(need)}`,
        { ...waitingOn('browser', 'slow', { value: `${times(delivery / need)} real time` }), actions: ['release'] })
    }
    return result('browser', 'Loading into the browser', sent ? `${Math.floor(ahead)} s ready · ${sent}` : `${Math.floor(ahead)} s of video is ready on the server`, waitingOn('browser', 'work'))
  }
  if (blocked && torrent) {
    const peers = torrent.peers.length
    const counted = `${peers} ${peers === 1 ? 'peer' : 'peers'}`
    const share = Math.min(99, Math.floor(blocked.received / blocked.total * 100))
    const received = { value: `${share}% received`, progress: { value: share / 100, label: `Next ${formatBytes(blocked.total)} needed: ${share}% received` } }
    if (!peers) return result('peers', 'No peers connected', 'Still looking for someone to send it', { ...waitingOn('download', 'bad', { value: 'no peers' }), actions: ['release'] })
    // Containers that keep their index at the end need it before anything can play
    const tail = blocked.nearEnd && (!duration || position < duration * 0.9)
    if ((download ?? 0) < SILENT_RATE && blocked.forMs >= 5000) {
      return result(tail ? 'tail' : 'silent', tail ? 'Waiting for the end of the file' : 'Peers aren’t sending',
        tail ? 'No peer is sending the index at its end' : `${counted} connected, none sending`,
        { ...waitingOn('download', 'bad', { ...received, value: 'no data' }), actions: ['release'] })
    }
    if (tail) return result('tail', 'Waiting for the end of the file', 'This file keeps its index at the end', { ...waitingOn('download', 'work', received), actions: ['release'] })
    const tooSlow = !!need && download != null && download < 0.9 * need
    const evidence = [rateText, counted, ...(need ? [`needs ${formatSpeed(need)}`] : [])].join(' · ')
    if (!decision && input.status?.preparation === 'probing') return result('probe', formatCheck, evidence, waitingOn('download', 'work', received))
    if (tooSlow) return result('download-slow', 'Download is too slow', evidence, { ...waitingOn('download', 'slow', received), actions: ['release'] })
    return result('download', position >= 1 ? `Downloading from ${formatClock(position)}` : 'Waiting for the download', evidence, { ...waitingOn('download', 'work', received), actions: ['release'] })
  }
  if (!decision) {
    if (input.status?.preparation === 'probing') return result('probe', formatCheck, input.audio ? 'Reading the audio track' : 'Reading the video and audio tracks', complete ? {} : waitingOn('download', 'work'))
    return result('decision', 'Preparing playback', 'Choosing how to play this file')
  }
  const target = input.deferredSeek ?? 0
  if (target > 0 && session) {
    const share = Math.min(99, Math.max(0, Math.floor(session.produced / target * 100)))
    return result('growing', `Converting up to ${formatClock(target)}`, 'This file plays only as far as converted',
      waitingOn('convert', 'work', { value: `${share}% converted`, progress: { value: share / 100, label: `${formatClock(session.produced)} of ${formatClock(target)} converted` } }))
  }
  if (slow && ahead < 3 * rate) return result('slow', 'Conversion is too slow', converting, { ...waitingOn('convert', 'slow', { value: `${times(session.speed!)} real time` }), actions: ['release'] })
  if (decision.mode === 'browser-remux' && buffer < 1 && (remux?.ahead ?? 0) < 1 && !remux?.done) {
    return result('repackaging', 'Repackaging in this browser', 'Preparing the file for playback', { ...waitingOn('convert', 'work'), actions: waitingMs >= PREPARING_MS ? ['server'] : [] })
  }
  if (decision.session && ahead < 1) {
    return result('conversion', decision.mode === 'transcode' ? 'Converting video' : 'Preparing the stream', 'Waiting for the next playable part', waitingOn('convert', 'work'))
  }
  if (torrent && (complete || ahead > 1)) {
    return result('browser', 'Loading into the browser',
      ahead > 1 ? `${Math.floor(ahead)} s of video is ready on the server` : 'Waiting for the browser to buffer it',
      waitingOn('browser', 'work'))
  }
  return result('waiting', 'Playback is waiting', 'The cause isn’t identified yet')
}
