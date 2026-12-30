// Whether a device can play a release, estimated from its name. It follows decide() in @magplay/playback, which
// judges the probed file at play time; here only what the name says is known.
import type { BrowserCapabilities, PlaybackSupport, ReleaseFormat } from '@magplay/api-contract'

/** This browser's codecs and what the server does for the rest. */
export interface PlaybackDevice extends PlaybackSupport {
  caps: Partial<BrowserCapabilities>
}

export type Playability =
  | { outcome: 'yes', how: 'direct' | 'remux' | 'transcode' }
  | { outcome: 'no' }
  /** The name states no format this can judge, or the release holds nothing to play. */
  | { outcome: 'unknown' }

/** `warning` marks a release known to hold no video (a program, an archive, a file list without one). */
export function playability (format: ReleaseFormat, device: PlaybackDevice, warning?: string | null): Playability {
  const { video, tenBit, audio, container } = format
  const { audioOnly } = format
  if (!warning && audioOnly) {
    // Audio files play as they are or not at all: nothing converts them
    const needs = audioOnly === 'opus' ? 'ogg' : audioOnly === 'ogg' || audioOnly === 'alac' ? audioOnly : null
    return !needs || device.caps[needs] ? { outcome: 'yes', how: 'direct' } : { outcome: 'no' }
  }
  if (warning || !video) return { outcome: 'unknown' }
  // Browsers don't decode 10-bit H.264 (Hi10P)
  const videoOk = video !== 'other' && !!device.caps[video] && !(video === 'h264' && tenBit)
  if (!videoOk) {
    return device.transcoding && device.serverConversion ? { outcome: 'yes', how: 'transcode' } : { outcome: 'no' }
  }
  const native = container === null ||
    (container === 'mp4' && video !== 'vp9') ||
    (container === 'webm' && (video === 'vp9' || video === 'av1'))
  // TrueHD has no browser capability: nothing plays it as it is
  if (native && audio.every(a => a !== 'truehd' && a !== 'dts' && device.caps[a])) return { outcome: 'yes', how: 'direct' }
  if (device.serverConversion) return { outcome: 'yes', how: 'remux' }
  // Without ffmpeg the browser, or Node, repackages these containers and converts every common audio format but TrueHD.
  // A file with several tracks plays if any of them does.
  const repackable = container !== 'other' && (!audio.length || audio.some(a => a !== 'truehd'))
  return repackable ? { outcome: 'yes', how: 'remux' } : { outcome: 'no' }
}
