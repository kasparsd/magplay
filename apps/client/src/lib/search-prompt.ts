// What the search box offers: magnet links and info hashes always work, keyword search needs a configured source.
import type { StatusCheck } from '@magplay/api-contract'

/** The server registers the `sources` check only while no source is configured. */
export const hasSources = (checks: readonly StatusCheck[]): boolean => !checks.some(c => c.id === 'sources')

export const searchPlaceholder = (checks: readonly StatusCheck[]): string =>
  hasSources(checks) ? 'Search, magnet link or hash…' : 'Paste a magnet link or hash…'
