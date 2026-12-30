// The playback estimate on a release row: the same one the Playback filter uses, so the two never disagree.
import type { ReleaseFormat } from '@magplay/api-contract'
import { playability } from '@magplay/release-info'
import type { Playability, PlaybackDevice } from '@magplay/release-info'
import { device, onDeviceChange } from './device.ts'

export interface Estimated { format?: ReleaseFormat | undefined, warning?: string | null | undefined }

export const estimate = (r: Estimated, on: PlaybackDevice = device()): Playability =>
  r.format ? playability(r.format, on, r.warning) : { outcome: 'unknown' }

const LABELS = {
  direct: ['likely direct', 'Judging by the name, this browser plays it. The file may still need repackaging.'],
  remux: ['likely remux', 'Judging by the name, it plays after repackaging the file or converting its audio. The video is not re-encoded.'],
  transcode: ['likely transcode', 'Judging by the name, the server re-encodes the video to play it here.'],
  no: ['can’t play here', 'Judging by the name, this browser and server can’t play it. Open it in an external player.'],
} as const
const AUDIO_TITLES: Partial<Record<keyof typeof LABELS, string>> = {
  direct: 'Judging by the name, this browser plays it.',
  no: 'Judging by the name, this browser can’t play this audio format. Open it in an external player.',
}

function paint (badge: HTMLElement, r: Estimated): void {
  const result = estimate(r)
  badge.hidden = result.outcome === 'unknown'
  if (result.outcome === 'unknown') return
  const how = result.outcome === 'yes' ? result.how : 'no'
  const [text, videoTitle] = LABELS[how]
  const title = (r.format?.audioOnly && AUDIO_TITLES[how]) || videoTitle
  badge.textContent = text
  badge.title = title
  badge.className = `badge${result.outcome === 'yes' ? ' good' : ''}`
}

const painted = new WeakMap<Element, Estimated>()

export function playbackBadge (r: Estimated): HTMLSpanElement {
  const badge = document.createElement('span')
  badge.dataset.playback = ''
  painted.set(badge, r)
  paint(badge, r)
  return badge
}

onDeviceChange(() => {
  for (const badge of document.querySelectorAll<HTMLElement>('[data-playback]')) {
    const r = painted.get(badge)
    if (r) paint(badge, r)
  }
})
