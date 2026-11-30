// The Playback, Quality, Size and Sort filters, the same on every list of releases.
import type { PlaybackDevice } from '@magplay/release-info'
import { filterMenu } from './filter-menu.ts'
import type { FilterOption } from './filter-menu.ts'
import { countChoices, PLAYBACK, QUALITY, SIZES, SORTS } from './filters.ts'
import type { Choice, Filterable, FilterGroup, Filters } from './filters.ts'

/** Filters as URL values: lists are comma-separated. */
export interface FilterParams { play: string, res: string, size: string, sort: string }
export const NO_FILTERS = { play: '', res: '', size: '' } as const

export interface ReleaseFilters {
  buttons: HTMLButtonElement[]
  /** Shows the choices and how many of `items` each would leave. */
  update: (items: readonly Filterable[], filters: Filters, device: PlaybackDevice) => void
  setDisabled: (disabled: boolean) => void
}

export function releaseFilters (onChange: (changes: Partial<FilterParams>) => void): ReleaseFilters {
  const playback = filterMenu({ name: 'Playback', multiple: true, onChange: values => { onChange({ play: values.join(',') }) } })
  const quality = filterMenu({ name: 'Quality', multiple: true, onChange: values => { onChange({ res: values.join(',') }) } })
  const size = filterMenu({ name: 'Size', neutral: '', onChange: ([value = '']) => { onChange({ size: value }) } })
  const sort = filterMenu({ name: 'Sort', bare: true, onChange: ([value = 'seeders']) => { onChange({ sort: value }) } })
  const menus = [playback, quality, size, sort]
  return {
    buttons: menus.map(m => m.button),
    update (items, filters, device) {
      const counted = (group: FilterGroup, choices: readonly Choice[]): FilterOption[] => {
        const counts = countChoices(items, group, filters, device)
        return choices.map(c => ({ ...c, count: String(counts.get(c.value)), disabled: !counts.get(c.value) }))
      }
      playback.update({ options: counted('play', PLAYBACK), selected: filters.play, note: 'Playback is estimated from each release’s name.' })
      quality.update({ options: counted('res', QUALITY), selected: filters.res })
      size.update({ options: counted('size', SIZES), selected: [filters.size] })
      sort.update({ options: SORTS, selected: [filters.sort] })
    },
    setDisabled: disabled => { for (const m of menus) m.setDisabled(disabled) },
  }
}
