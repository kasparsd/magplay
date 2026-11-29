// Pure diagnosis of a playback wait: which step is being waited on, and the measurement that shows it. Playback is a
// chain (download, convert, browser), so one step is named, and only what was observed is claimed: low output speed
// doesn't prove an overloaded CPU, and only a read that is blocked on missing pieces makes the download the delay.
import type { PlaybackDecision, ReadWait, SessionStats, TorrentStatus } from '@magplay/api-contract'
import { formatBytes, formatClock, formatSpeed } from './format.ts'

export type PlaybackPhase = 'loading' | 'starting' | 'playlist' | 'buffering' | 'playing' | 'paused' | 'blocked' | 'idle' | 'error'
export type PlaybackAction = 'external' | 'release' | 'retry' | 'play'
export interface PlaybackProblem { title: string, description: string, actions: PlaybackAction[] }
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
  value: string
  /** `slow` marks the step being waited on and `bad` one that can't continue; '' claims nothing. */
  state: 'ok' | 'slow' | 'bad' | ''
}
export interface PlaybackExplanation {
  key: string
  kind: 'waiting' | 'warning' | 'error'
  title: string
  /** One line saying what was measured. */
  evidence: string
  /** The chain, without the steps this playback doesn't have; empty when the wait can't be placed on it. */
  steps: PlaybackStep[]
  /** Progress toward something that finishes; null when nothing is measured. */
  progress: { value: number, label: string } | null
  actions: PlaybackAction[]
  facts: Array<[string, string]>
}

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
  const slow = !!(session?.running && !session.paused && session.speed != null && session.speed < rate && slowSamples >= 3)
  /** The server has video the browser hasn't received, so neither downloading nor converting is the delay. */
  const undelivered = !!session && ahead - buffer > 1
  const percent = file ? complete ? 100 : Math.min(99, Math.floor(file.progress * 100)) : null
  // A read of the file that is stuck on missing pieces, while playback has nothing prepared to go on with
  const blocked: ReadWait | null = torrent?.wait && torrent.wait.forMs >= 1000 && !complete && (!decision || (local ? buffer < 1 : ahead < 1)) ? torrent.wait : null

  const rateText = download == null ? '' : formatSpeed(download)
  const speedText = download != null && need ? `${times(download / need)} real time` : rateText

  /** The chain with `culprit` marked, its measurement replaced by `culpritValue` when that says more. */
  function steps (culprit?: PlaybackStepId, state: PlaybackStep['state'] = 'slow', culpritValue?: string): PlaybackStep[] {
    const unknown = !fresh
    const starved = culprit === 'download'
    const chain: PlaybackStep[] = [{
      id: 'download',
      value: unknown || !torrent ? 'unknown' : complete ? 'file complete' : speedText,
      state: !unknown && (complete || undelivered || ahead >= 1) ? 'ok' : '',
    }]
    if (decision && decision.mode !== 'direct') {
      const browser = decision.mode === 'browser-remux'
      const speed = browser ? remux?.speed : session?.paused ? null : session?.speed
      const ready = browser ? remux?.ahead ?? 0 : ahead
      const value = unknown
        ? 'unknown'
        : starved
          ? 'waits for data'
          : culprit === 'convert' && speed != null
            ? `${times(speed)} real time`
            : browser && remux?.done ? 'done' : ready >= 1 ? `${Math.floor(ready)} s ahead` : speed != null ? `${times(speed)} real time` : 'working'
      chain.push({ id: 'convert', value, state: !unknown && !starved && ready >= 1 ? 'ok' : '' })
    }
    chain.push({ id: 'browser', value: unknown ? 'unknown' : decision ? `${Math.max(0, Math.floor(buffer))} s ready` : 'not started', state: '' })
    return chain.map(step => step.id === culprit ? { ...step, state, value: culpritValue ?? step.value } : step)
  }

  const facts: Array<[string, string]> = [
    ...(decision ? [['Playback mode', `${decision.mode}: ${decision.reason}`] as [string, string]] : []),
    ...(torrent ? [['Torrent', `${torrent.peers.length} connected peers · ${formatSpeed(torrent.downloadSpeed)} for the whole torrent`] as [string, string]] : []),
    ...(percent != null ? [['File on the server', `${percent}%`] as [string, string]] : []),
    ...(need ? [['Playback needs', `about ${formatSpeed(need)} on average`] as [string, string]] : []),
    ...(session ? [['Prepared on the server', `${Math.floor(ahead)} s ahead of the playhead`] as [string, string]] : []),
    ...(decision ? [['Buffered in the browser', `${Math.max(0, Math.floor(buffer))} s`] as [string, string]] : []),
    ['Playback speed', `${rate}×`],
    ['Status', fresh ? input.status ? 'Current server status' : 'Waiting for the first server status' : 'Server status unavailable or out of date'],
    ...(session?.error ? [['Reported error', session.error] as [string, string]] : []),
  ]
  const result = (key: string, title: string, evidence: string, extra: Partial<Pick<PlaybackExplanation, 'kind' | 'steps' | 'progress' | 'actions'>> = {}): PlaybackExplanation =>
    ({ key, title, evidence, kind: 'waiting', steps: [], progress: null, actions: [], facts, ...extra })

  if (phase === 'error' && problem) return result('error', problem.title, problem.description, { kind: 'error', actions: problem.actions })
  if (session?.failed) return result('conversion-error', 'Video conversion stopped', 'The server couldn’t finish converting this file.', { kind: 'error', steps: steps('convert', 'bad', 'stopped'), actions: ['retry', 'external'] })
  if (phase === 'blocked') return result('autoplay', 'Press play to start', 'Your browser blocked automatic playback.', { actions: ['play'] })
  const converting = session?.speed != null ? `The server converts ${session.speed.toFixed(1)} s of video per second${rate === 1 ? '' : `, and playback needs ${rate}`}` : ''
  // Not enough conversion speed while video is still playing is a small advisory, not a stall
  if (phase === 'playing') {
    return slow && ahead < 30 * rate && buffer < 30 * rate
      ? result('capacity', 'Conversion is falling behind', converting, { kind: 'warning', actions: ['external'] })
      : null
  }
  if (waitingMs < 1000) return result('brief', 'Preparing playback…', '')
  if (!fresh) return result('unknown', 'Playback is waiting', 'The playback status is unavailable. Checking again.', { steps: steps() })
  if (decision?.session && input.status && !input.status.session) {
    return result('session-lost', 'The playback session ended', 'The prepared stream is gone. Try again to start a new one.', { kind: 'error', steps: steps('convert', 'bad', 'ended'), actions: ['retry', 'external'] })
  }
  // While cached data is being checked, pieces on disk can look missing, so this comes before any claim about peers
  if (!decision && input.status?.preparation === 'loading-file') {
    return result('file', 'Loading the file', 'Reading torrent information and checking the data on the server.', { steps: steps('download', 'slow', 'checking') })
  }
  if (undelivered) {
    return result('browser', 'Loading into the browser', `${Math.floor(ahead)} s of video is ready on the server.`, { steps: steps('browser'), actions: ['external'] })
  }
  if (blocked && torrent) {
    const peers = torrent.peers.length
    const from = `from ${peers} ${peers === 1 ? 'peer' : 'peers'}`
    const share = Math.min(99, Math.floor(blocked.received / blocked.total * 100))
    const progress = { value: share / 100, label: `Next ${formatBytes(blocked.total)} needed: ${share}% received` }
    if (!peers) return result('peers', 'No peers connected', 'Nobody is sending this file right now. Still looking.', { steps: steps('download', 'bad', 'no peers'), actions: ['release'] })
    // Containers that keep their index at the end need it before anything can play
    const tail = blocked.nearEnd && (!duration || position < duration * 0.9)
    if ((download ?? 0) < SILENT_RATE && blocked.forMs >= 5000) {
      return result(tail ? 'tail' : 'silent', tail ? 'Waiting for the end of the file' : 'Peers aren’t sending',
        tail ? 'This file keeps its video index at the end, and no peer is sending that part.' : `${peers} ${peers === 1 ? 'peer is' : 'peers are'} connected, but no data is arriving.`,
        { steps: steps('download', 'bad', 'no data'), progress, actions: tail ? ['external', 'release'] : ['release'] })
    }
    if (tail) return result('tail', 'Waiting for the end of the file', 'This file keeps its video index at the end, which has to arrive before playback can start.', { steps: steps('download', 'slow', 'fetching the end'), progress, actions: ['external', 'release'] })
    const tooSlow = !!need && download != null && download < 0.9 * need
    const evidence = [
      `${rateText} ${from}`,
      ...(need && download != null ? [tooSlow ? `this video needs about ${formatSpeed(need)} on average` : download >= 1.5 * need ? `about ${Math.round(download / need)}× what this video needs` : `this video needs about ${formatSpeed(need)}`] : []),
    ].join(' · ')
    // Fast enough in general: what matters is which part of the file is on its way
    const chain = steps('download', 'slow', tooSlow ? undefined : position >= 1 ? `fetching ${formatClock(position)}` : 'fetching')
    if (!decision && input.status?.preparation === 'probing') return result('probe', 'Checking the video format', evidence, { steps: chain, progress })
    if (tooSlow) return result('download-slow', 'Download is too slow', evidence, { steps: chain, progress, actions: ['release'] })
    return result('download', position >= 1 ? `Downloading from ${formatClock(position)}` : 'Waiting for the download', evidence, { steps: chain, progress, actions: ['release'] })
  }
  if (!decision) {
    if (input.status?.preparation === 'probing') return result('probe', 'Checking the video format', 'Reading the video and audio tracks to choose how to play this file.', { steps: steps() })
    return result('decision', 'Preparing playback', 'Waiting for the server to choose how to play this file.', { steps: steps() })
  }
  const target = input.deferredSeek ?? 0
  if (target > 0 && session && !session.failed) {
    const share = Math.min(0.99, Math.max(0, session.produced / target))
    return result('growing', `Converting up to ${formatClock(target)}`, 'This file can only be played as far as it has been converted.',
      { steps: steps('convert'), progress: { value: share, label: `${formatClock(session.produced)} of ${formatClock(target)} converted` }, actions: ['external'] })
  }
  if (slow && ahead < 3 * rate) return result('slow', 'Conversion is too slow', converting, { steps: steps('convert'), actions: ['external', 'release'] })
  if (decision.mode === 'browser-remux' && buffer < 1 && (remux?.ahead ?? 0) < 1 && !remux?.done) {
    return result('repackaging', 'Repackaging in this browser', 'This browser is reading the file and preparing it for playback.', { steps: steps('convert'), actions: ['external'] })
  }
  if (decision.session && ahead < 1) {
    return decision.mode === 'transcode'
      ? result('conversion', 'Converting video', 'This browser needs a different video format. Waiting for the next playable part.', { steps: steps('convert') })
      : result('conversion', 'Preparing the stream', 'Repackaging the file for this browser. Waiting for the next playable part.', { steps: steps('convert') })
  }
  if (torrent && (complete || ahead > 1)) {
    return result('browser', 'Loading into the browser',
      ahead > 1 ? `${Math.floor(ahead)} s of video is ready on the server.` : 'The file is on the server. Waiting for the browser to buffer it.',
      { steps: steps('browser'), actions: ['external'] })
  }
  return result('waiting', 'Playback is waiting', 'The cause isn’t identified yet.', { steps: steps() })
}
