// The Player's Stats panel: three lanes on one 3-minute axis (swarm → transcoder → buffer),
// so a stall lines up with the stage that caused it. Samples come from the page's 2 s status poll and
// live only in memory; a reload starts empty.

import { el, formatSpeed, count } from './ui.ts'
import { sparkline } from './sparkline.ts'
import type { SparkLayer } from './sparkline.ts'
import { SAMPLES, stallSummary } from './perf-samples.ts'
import type { PerfSample, StallCause } from './perf-samples.ts'

const top = (values: Array<number | null>, floor: number): number => Math.max(floor, ...values.filter((v): v is number => v != null)) * 1.15

function lane (name: string, value: string, sub: string, layers: SparkLayer[], max: number, extra: Pick<Parameters<typeof sparkline>[0], 'bands' | 'refs'> = {}, note: Node | false = false): HTMLDivElement {
  return el('div', { className: 'lane' },
    el('div', { className: 'lane-label' }, el('span', { textContent: name }), el('b', { textContent: value }), el('small', { textContent: sub })),
    el('div', { className: 'lane-plot' }, sparkline({ slots: SAMPLES, max, layers, ...extra }), note))
}

const swatch = (className: string, text: string): HTMLSpanElement => el('span', {}, el('i', { className: `swatch ${className}` }), text)

export interface StatsOptions {
  /** No ffmpeg: the browser plays the file itself. */
  direct: boolean
  /** How much of the file the server has (0–1), once the torrent is loaded. */
  onServer?: number | undefined
  /** ffmpeg has exited: the whole file is converted. */
  finished?: boolean
}

/**
 * The lanes, axis and legend for `history`. Direct mode has no ffmpeg, so the Transcoder lane and the
 * converted-ahead area are left out; the CPU area is left out while the server can't measure CPU.
 * Before the first sample the same charts are drawn empty, so nothing moves when data arrives.
 */
export function statsView (history: readonly PerfSample[], { direct, onServer, finished }: StatsOptions): HTMLElement[] {
  const server = el('p', { className: 'on-server', textContent: `${onServer === undefined ? '…' : `${Math.round(onServer * 100)}%`} of this file is on the server` })
  const last = history.at(-1)
  const download = history.map(s => s.download)
  // A stall is shaded in the lane it waited on, so the red says which stage was at fault
  const stalled = (...causes: StallCause[]) => ({ on: history.map(s => !!s.stall && causes.includes(s.stall)), className: 'stall' })
  const lanes = [
    lane('Swarm', last ? formatSpeed(last.download) : '—', last ? count(last.peers, 'peer') : 'waiting for data',
      [{ data: download, kind: 'area', className: 'dl' }, { data: download, kind: 'line', className: 'dl' }], top(download, 1e6), { bands: [stalled('download')] }),
  ]
  const hasCpu = history.some(s => s.cpu != null)
  if (!direct) {
    const speeds = history.map(s => s.paused ? null : s.speed)
    // Remux runs at 50–100×; only the range around 1× matters, so the scale stops at 4× (faster is drawn at the top)
    const max = Math.min(top(speeds, 2), 4)
    const layers: SparkLayer[] = [
      ...(hasCpu ? [{ data: history.map(s => s.cpu == null ? null : s.cpu * max), kind: 'area' as const, className: 'cpu' }] : []),
      { data: speeds, kind: 'line', className: 'ff' },
    ]
    const refLabel = el('span', { className: 'ref-label', textContent: '1× realtime' })
    refLabel.style.bottom = `${(1 / max) * 100}%`
    const sub = [finished && 'finished', last?.cpu != null && `CPU ${Math.round(last.cpu * 100)}%`, last?.fps && `${Math.round(last.fps)} fps`].filter(Boolean).join(' · ')
    lanes.push(lane('Transcoder', !last ? '—' : last.paused ? 'Paused' : last.speed ? `${last.speed.toFixed(1)}×` : '…', sub || 'ffmpeg', layers, max,
      { bands: [{ on: history.map(s => s.paused), className: 'paused' }, stalled('convert')], refs: [{ value: 1, className: 'realtime' }] },
      refLabel))
  }
  const ahead = history.map(s => s.ahead)
  const buffer = history.map(s => s.buffer)
  const bufferLayers: SparkLayer[] = [
    ...(direct ? [] : [{ data: ahead, kind: 'area' as const, className: 'ahead' }]),
    { data: buffer, kind: 'line', className: 'buf' },
  ]
  const bufferSub = [!direct && last?.ahead != null && `ffmpeg ${Math.round(last.ahead)} s ahead`, stallSummary(history)].filter(Boolean).join(' · ')
  lanes.push(lane('Buffer', last ? `${Math.round(last.buffer)} s` : '—', bufferSub || 'in the browser', bufferLayers, top([...ahead, ...buffer], 30),
    { bands: [stalled('browser', 'unknown')] }))
  const legend = [
    swatch('dl', 'Download'),
    !direct && swatch('ff', 'ffmpeg speed'),
    !direct && hasCpu && swatch('cpu', 'ffmpeg CPU, share of all cores'),
    !direct && swatch('paused', 'ffmpeg paused 240 s ahead'),
    !direct && swatch('ahead', 'Converted ahead'),
    swatch('buf', 'Browser buffer'),
    swatch('stall', 'Stalled, waiting on this'),
  ]
  return [
    server,
    el('div', { className: 'lanes' }, ...lanes,
      el('div', { className: 'lane axis', ariaHidden: 'true' }, el('span'), el('div', {}, el('span', { textContent: '3 min ago' }), el('span', { textContent: 'now' })))),
    el('div', { className: 'legend' }, ...legend),
  ]
}
