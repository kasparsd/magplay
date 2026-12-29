// The Player's last 3 minutes of status polls, for the Stats lanes. Samples live only in memory.
import type { PlaybackStepId } from './playback-status.ts'

/** 90 polls at 2 s: the last 3 minutes. */
export const SAMPLES = 90

/** The step a stall waited on, as the wait panel names it. */
export type StallCause = PlaybackStepId | 'unknown'

export interface PerfSample {
  /** Torrent download, bytes per second. */
  download: number
  peers: number
  /** ffmpeg speed × realtime; null in direct mode or before ffmpeg reports. */
  speed: number | null
  fps: number | null
  /** ffmpeg's share of all cores (0–1), or null where the server can't measure it. */
  cpu: number | null
  /** ffmpeg is stopped because it is far enough ahead. */
  paused: boolean
  /** Seconds converted ahead of the playhead; null in direct mode. */
  ahead: number | null
  /** Seconds the browser has buffered ahead of the playhead. */
  buffer: number
  /** What the video waited on during this sample; null when it didn't wait. */
  stall: StallCause | null
}

const CAUSES: ReadonlyArray<[StallCause, string]> = [['download', 'download'], ['convert', 'conversion'], ['browser', 'browser']]

/** The stalls and what each waited on last, such as "1 stall: browser" or "3 stalls: 2 download, 1 browser"; '' without any. */
export function stallSummary (history: readonly PerfSample[]): string {
  const stalls: StallCause[] = []
  history.forEach(({ stall }, i) => {
    if (!stall) return
    if (!history[i - 1]?.stall) stalls.push(stall)
    else if (stall !== 'unknown') stalls[stalls.length - 1] = stall
  })
  if (!stalls.length) return ''
  if (stalls.length === 1) return ['1 stall', ...CAUSES.filter(([cause]) => cause === stalls[0]).map(([, name]) => name)].join(': ')
  const named = CAUSES.map(([cause, name]) => ({ n: stalls.filter(s => s === cause).length, name })).filter(({ n }) => n)
  return [`${stalls.length} stalls`, ...(named.length ? [named.map(({ n, name }) => `${n} ${name}`).join(', ')] : [])].join(': ')
}

/** Adds a sample, keeping the newest SAMPLES. */
export function record (history: PerfSample[], sample: PerfSample): void {
  history.push(sample)
  history.splice(0, history.length - SAMPLES)
}
