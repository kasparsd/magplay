// What the search box offers: magnet links and info hashes always work, keyword search needs a configured source.
import { BUILT_IN_INDEX } from '@magplay/api-contract'
import type { SettingsResponse, SourceReport, StatusCheck } from '@magplay/api-contract'

/** The server registers the `sources` check only while no source is configured. */
export const hasSources = (checks: readonly StatusCheck[]): boolean => !checks.some(c => c.id === 'sources')

export const searchPlaceholder = (checks: readonly StatusCheck[]): string =>
  hasSources(checks) ? 'Search, magnet link or hash…' : 'Paste a magnet link or hash…'

/** Whether to offer turning the built-in index on: it is off, and the environment doesn't decide it. */
export const offersBuiltIn = ({ values, meta }: SettingsResponse): boolean =>
  values['magdex.enabled'] === false && meta['magdex.enabled']?.source !== 'env'

/** What to say instead of "Nothing found" when the built-in index, which fills over days, was all that was asked. */
export function emptyIndexNote (sources: readonly SourceReport[], checks: readonly StatusCheck[]): string | null {
  const [only] = sources
  if (sources.length !== 1 || only?.name !== BUILT_IN_INDEX || !only.ok) return null
  const size = checks.find(c => c.id === 'magdex' && c.level === 'ok')?.value
  return `Nothing found yet. The built-in index is still filling${size ? `: ${size} so far` : ''}.`
}
