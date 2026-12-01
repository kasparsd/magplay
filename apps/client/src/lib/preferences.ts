// This browser's settings (the "browser" scope of the settings schema), in localStorage.
// Each one has its own key, the same keys the Player reads and writes through recall()/remember():
// the schema key 'player.volume' is stored as JSON under 'magplay:player:volume'.
import { SETTINGS, isValueDef, validate } from '@magplay/api-contract'

/** localStorage keys this client owns, in one place so every page and the Player agree on them. */
export const STORAGE_KEYS = {
  /** The last connection test: { at, downBytesPerSec, latencyMs }. */
  connection: 'magplay:connection',
} as const

/** Browser-scope setting keys, by what they are. */
export const PREFERENCE = {
  volume: 'player.volume',
  muted: 'player.muted',
  browserConvert: 'playback.browserConvert',
  shareHistory: 'history.shared',
} as const

/** The localStorage key for one browser setting: 'player.volume' → 'magplay:player:volume'. */
export const preferenceStorageKey = (key: string): string => `magplay:${key.replace(/\./g, ':')}`

export interface Preferences {
  /** 0–1. */
  'player.volume': number
  'player.muted': boolean
  /** Default on: this browser converts audio and repackages MKV itself when the server has no ffmpeg. Off hands that to the server's Node remux. */
  'playback.browserConvert': boolean
  /** Default on: positions and the home page lists are the server's. Off: this browser keeps its own. */
  'history.shared': boolean
}
export type PreferenceKey = keyof Preferences

export type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>

const browserDefs = SETTINGS.filter(isValueDef).filter(d => d.scope === 'browser')

function storage (): PreferenceStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null // blocked storage throws on access
  }
}

function readOne (store: PreferenceStorage | null, key: string): unknown {
  try {
    return JSON.parse(store?.getItem(preferenceStorageKey(key)) ?? 'null') as unknown
  } catch {
    return null
  }
}

/** Every browser setting, each parsed against the schema; missing or invalid values fall back to the default. */
export function readPreferences (store: PreferenceStorage | null = storage()): Preferences {
  const out: Record<string, unknown> = {}
  for (const def of browserDefs) {
    const raw = readOne(store, def.key)
    const result = raw === null ? null : validate(def, raw)
    out[def.key] = result?.ok ? result.value : def.default
  }
  // validate() above uses the schema; narrow its dynamic output before exposing the typed preference API.
  const volume = out[PREFERENCE.volume]
  const muted = out[PREFERENCE.muted]
  const browserConvert = out[PREFERENCE.browserConvert]
  const shareHistory = out[PREFERENCE.shareHistory]
  if (typeof volume !== 'number' || typeof muted !== 'boolean' || typeof browserConvert !== 'boolean' || typeof shareHistory !== 'boolean') throw new Error('Browser preference schema does not match Preferences')
  return { 'player.volume': volume, 'player.muted': muted, 'playback.browserConvert': browserConvert, 'history.shared': shareHistory }
}

export const getPreference = <K extends PreferenceKey>(key: K, store: PreferenceStorage | null = storage()): Preferences[K] => readPreferences(store)[key]

/** Saves one browser setting. Returns false (and saves nothing) when the value isn't valid for it. */
export function setPreference<K extends PreferenceKey> (key: K, value: Preferences[K], store: PreferenceStorage | null = storage()): boolean {
  const def = browserDefs.find(d => d.key === key)
  const result = def && validate(def, value)
  if (!result?.ok) return false
  try {
    store?.setItem(preferenceStorageKey(key), JSON.stringify(result.value))
  } catch {}
  return true
}
