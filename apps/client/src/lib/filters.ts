// Narrowing and sorting a list of releases in the browser: pure functions over what each release's name says.
import type { ReleaseFormat } from '@magplay/api-contract'
import { playability } from '@magplay/release-info'
import type { PlaybackDevice } from '@magplay/release-info'

export interface Filterable {
  format: ReleaseFormat
  warning?: string | null | undefined
  /** Bytes. */
  size: number | null
  seeders: number | null
}

export interface Choice { value: string, label: string }

export const PLAYBACK: readonly Choice[] = [{ value: 'yes', label: 'Playable' }, { value: 'no', label: 'Can’t play' }, { value: 'unknown', label: 'Unknown' }]
export const QUALITY: readonly Choice[] = [
  { value: '2160p', label: '4K' }, { value: '1440p', label: '1440p' }, { value: '1080p', label: '1080p' }, { value: '720p', label: '720p' },
  { value: 'sd', label: 'SD' }, { value: 'other', label: 'Other or unknown' },
]
/** The value is a limit in GB; '' is any size. */
export const SIZES: readonly Choice[] = [{ value: '', label: 'Any size' }, { value: '2', label: 'Under 2 GB' }, { value: '5', label: 'Under 5 GB' }, { value: '15', label: 'Under 15 GB' }]
export const SORTS: readonly Choice[] = [{ value: 'seeders', label: 'Most seeded' }, { value: 'small', label: 'Smallest' }, { value: 'large', label: 'Largest' }]
const GB = 1e9 // as formatBytes counts

export interface Filters {
  /** Empty lists mean any. */
  play: string[]
  res: string[]
  size: string
  sort: string
}

export type FilterGroup = 'play' | 'res' | 'size'

/** A comma-separated URL value as the choices it names, in the choices' order; unknown values are dropped. */
export function parseList (value: string, choices: readonly Choice[]): string[] {
  const named = new Set(value.split(','))
  return choices.map(c => c.value).filter(v => named.has(v))
}

/** Filters as their URL strings; anything unknown reads as the default. */
export function parseFilters (q: { play: string, res: string, size: string, sort: string }): Filters {
  const one = (value: string, choices: readonly Choice[]): string => choices.some(c => c.value === value) ? value : choices[0]!.value
  return { play: parseList(q.play, PLAYBACK), res: parseList(q.res, QUALITY), size: one(q.size, SIZES), sort: one(q.sort, SORTS) }
}

/** Whether anything is being hidden; sorting hides nothing. */
export const isFiltered = ({ play, res, size }: Filters): boolean => !!(play.length || res.length || size)

/** The value a release has in a group that sorts releases into one bucket each. */
const bucket = (r: Filterable, group: 'play' | 'res', device: PlaybackDevice): string =>
  group === 'res' ? r.format.resolution ?? 'other' : playability(r.format, device, r.warning).outcome

/** A release of unknown size passes only "Any size". */
const under = (r: Filterable, limit: string): boolean => !limit || (r.size != null && r.size < Number(limit) * GB)

/** Whether `r` passes every filter, leaving out `skip`'s. */
function passes (r: Filterable, f: Filters, device: PlaybackDevice, skip?: FilterGroup): boolean {
  return (skip === 'play' || !f.play.length || f.play.includes(bucket(r, 'play', device))) &&
    (skip === 'res' || !f.res.length || f.res.includes(bucket(r, 'res', device))) &&
    (skip === 'size' || under(r, f.size))
}

/** The releases that pass, in the chosen order. "Most seeded" keeps the order given. */
export function applyFilters<T extends Filterable> (items: readonly T[], f: Filters, device: PlaybackDevice): T[] {
  const kept = items.filter(r => passes(r, f, device))
  if (f.sort === 'seeders') return kept
  const direction = f.sort === 'small' ? 1 : -1
  // Unknown sizes go last either way
  return kept.sort((a, b) => a.size == null || b.size == null ? Number(a.size == null) - Number(b.size == null) : (a.size - b.size) * direction)
}

/** How many releases each choice of a group would show, with the other filters as they are. */
export function countChoices (items: readonly Filterable[], group: FilterGroup, f: Filters, device: PlaybackDevice): Map<string, number> {
  const others = items.filter(r => passes(r, f, device, group))
  const choices = group === 'play' ? PLAYBACK : group === 'res' ? QUALITY : SIZES
  return new Map(choices.map(({ value }) => [value, others.filter(r => group === 'size' ? under(r, value) : bucket(r, group, device) === value).length]))
}
