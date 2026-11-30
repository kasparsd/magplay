// What this device can play: the browser's codecs, and what the server does for the rest (from /api/status).
// Release lists estimate playback from it, so they listen for changes.
import type { PlaybackSupport } from '@magplay/api-contract'
import type { PlaybackDevice } from '@magplay/release-info'
import { measureCaps } from './capabilities.ts'
import { recall, remember } from './storage.ts'

/** Until the server has said, assume the common case: it converts, but doesn't re-encode video. */
const ASSUMED: PlaybackSupport = { serverConversion: true, transcoding: false }
// The last answer, so a page doesn't relabel its rows once the status arrives
const KEY = 'playbackSupport'

let current: PlaybackDevice | null = null
const listeners = new Set<() => void>()

function stored (): PlaybackSupport {
  const value = recall(KEY) as Partial<PlaybackSupport> | null
  return typeof value?.serverConversion === 'boolean' && typeof value.transcoding === 'boolean' ? value as PlaybackSupport : ASSUMED
}

export function device (): PlaybackDevice {
  current ??= { caps: measureCaps(document.createElement('video'), window), ...stored() }
  return current
}

export function setPlaybackSupport (support: PlaybackSupport): void {
  const before = device()
  if (before.serverConversion === support.serverConversion && before.transcoding === support.transcoding) return
  current = { ...before, ...support }
  remember(KEY, support)
  for (const listener of listeners) listener()
}

export const onDeviceChange = (listener: () => void): void => { listeners.add(listener) }
