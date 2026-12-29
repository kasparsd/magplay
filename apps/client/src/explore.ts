// The explore page, /explore?type=&genre=&year=&res=&sort=: titles from the built-in index or BitMagnet, one tile each.
// Genre, year and quality take comma-separated lists: any of them matches.
import './lib/topbar.ts'
import type { ExploreFacets, ExploreResponse, ExploreTitle, FacetCount, LatestRelease } from '@magplay/api-contract'
import { api, ApiError } from './lib/api.ts'
import { filterMenu } from './lib/filter-menu.ts'
import type { FilterOption } from './lib/filter-menu.ts'
import { takeLatest } from './lib/resource.ts'
import { $, count, el, fill, loading, posterTile, recall, releaseRow, remember, requireElement, setError, setStatus, timeAgo } from './lib/ui.ts'
import { urlState } from './lib/url-state.ts'
import type { StateOf } from './lib/url-state.ts'
import { urls } from './lib/urls.ts'

// Unknown types fall through to the server's validation
const schema = {
  type: { default: 'movie' },
  genre: { default: '' },
  year: { default: '' },
  res: { default: '' },
  sort: { default: 'seeders', values: ['seeders', 'added'] },
}
type Filters = StateOf<typeof schema>
const url = urlState(schema)

const beginBrowse = takeLatest()
const beginFacets = takeLatest()
const beginLatest = takeLatest()
const status = $('#status')
const clear = requireElement('#clear', HTMLButtonElement)
let filters = url.get()
let page = 1
let shown = new Set<string>() // titles already on the page, so "Show more" doesn't repeat them

const choices = (...pairs: Array<[value: string, label: string]>): FilterOption[] => pairs.map(([value, label]) => ({ value, label }))
const TYPES = choices(['movie', 'Movies'], ['tv_show', 'TV shows'], ['music', 'Music'], ['audiobook', 'Audiobooks'], ['ebook', 'Books'],
  ['comic', 'Comics'], ['game', 'Games'], ['software', 'Software'], ['xxx', 'Adult'], ['unknown', 'Uncategorized'])
const SORTS = choices(['seeders', 'Most seeded'], ['added', 'Newest'])
const split = (value: string): string[] => value.split(',').filter(Boolean)

const RESOLUTIONS: Record<string, string> = { V2160p: '4K', V1440p: '1440p', V1080p: '1080p', V720p: '720p', V576p: '576p', V480p: '480p' }

function renderTile (t: ExploreTitle): HTMLAnchorElement {
  return el('a', { className: 'tile', href: urls.title(t) },
    posterTile(t.title),
    el('div', { className: 'info' },
      el('div', { className: 'sr-only', textContent: t.title }), // the tile shows it; this names the link for screen readers
      el('div', { className: 'meta', textContent: [t.year, t.rating && `★ ${t.rating}`].filter(Boolean).join(' · ') }),
      t.genres.length > 0 && el('div', { className: 'meta', textContent: t.genres.slice(0, 2).join(', ') }),
      el('div', { className: 'badges' },
        t.playable && el('span', { className: 'badge good', textContent: 'plays in browser' }),
        t.seeders != null && el('span', { className: 'badge', textContent: count(t.seeders, 'seeder') }))))
}

// BitMagnet's estimated counts can be 100× off (some genre counts), so only exact ones are shown
const exact = (o: FacetCount): string => o.estimate || o.count == null ? '' : o.count.toLocaleString()

// One query for each change of filters: several choices apply when their dialog closes
const type = filterMenu({ name: 'Type', bare: true, onChange: ([value = 'movie']) => { apply({ type: value }) } })
const several = (name: string, key: 'genre' | 'year' | 'res'): ReturnType<typeof filterMenu> =>
  filterMenu({ name, multiple: true, onClose: true, onChange: values => { apply({ [key]: values.join(',') }) } })
const genre = several('Genre', 'genre')
const year = several('Year', 'year')
const quality = several('Quality', 'res')
const sort = filterMenu({ name: 'Sort', bare: true, onChange: ([value = 'seeders']) => { apply({ sort: value }) } })
$('#filters').prepend(...[type, genre, year, quality, sort].map(m => m.button)) // before Clear filters

/** The counts for the current filters; null while they are on their way or after they failed. */
let facets: ExploreFacets | null = null
/** The last counts for this type: they name the options while new counts are on their way. */
let known: ExploreFacets | null = null
let facetsFailed = false

// Genre names arrive with the counts; remembering them labels a chosen genre at once next time
const genreNames = (): Record<string, string> => (recall('genres') ?? {}) as Record<string, string>

/** The filters as the dialogs show them, with BitMagnet's options and exact counts once known. */
function showFilters (): void {
  type.update({ options: TYPES, selected: [filters.type] })
  sort.update({ options: SORTS, selected: [filters.sort] })
  const listed = facets ?? known
  // A node of its own for each dialog: one node can only be in one place
  const note = (): HTMLElement | null => facetsFailed
    ? el('span', {}, 'Counts didn’t arrive in time. ', el('button', { type: 'button', className: 'button', textContent: 'Try again', onclick: () => { loadFacets(apiQuery()).catch(console.error) } }))
    : facets ? null : loading('Counting…')
  const counted = (o: FacetCount, label: string): FilterOption => ({ value: String(o.value), label, count: facets ? exact(o) : '' })
  const names = genreNames()
  const genres = (listed?.genres ?? []).map(g => counted(g, g.label ?? String(g.value)))
  for (const value of split(filters.genre)) if (!genres.some(g => g.value === value)) genres.push({ value, label: names[value] ?? '' })
  genre.update({ options: genres.sort((a, b) => a.label.localeCompare(b.label)), selected: split(filters.genre), note: note() })
  const years = (listed?.years ?? []).slice(0, 40).map(y => counted(y, String(y.value)))
  for (const value of split(filters.year)) if (!years.some(y => y.value === value)) years.push({ value, label: value })
  year.update({ options: years.sort((a, b) => Number(b.value) - Number(a.value)), selected: split(filters.year), note: note() })
  const order = Object.keys(RESOLUTIONS) // highest first
  const found = new Map((listed?.resolutions ?? []).map(r => [String(r.value), r]))
  const chosen = split(filters.res)
  quality.update({
    options: order.filter(value => found.has(value) || chosen.includes(value)).map(value => counted(found.get(value) ?? { value, count: 0, estimate: true }, RESOLUTIONS[value]!)),
    selected: chosen,
    note: note(),
  })
  clear.hidden = !(filters.genre || filters.year || filters.res)
}

const apiQuery = (): URLSearchParams => new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), page: String(page) })

async function load ({ append = false } = {}): Promise<void> {
  const signal = beginBrowse()
  const requestedPage = page
  if (!append) {
    page = 1
    shown = new Set()
    fill($('#tiles'))
    loadFacets(apiQuery()).catch(console.error)
  }
  setStatus(status, append ? 'Loading more…' : 'Loading…', 'busy')
  $('#more').hidden = true
  try {
    const data = await api<ExploreResponse>(`/api/explore?${apiQuery()}`, { signal })
    const fresh = data.titles.filter(t => !shown.has(`${t.source}:${t.id}`))
    for (const t of fresh) shown.add(`${t.source}:${t.id}`)
    $('#tiles').append(...fresh.map(renderTile))
    setStatus(status, shown.size ? '' : 'Nothing matches these filters.', shown.size ? '' : 'empty')
    $('#more').hidden = !data.hasMore
  } catch (err) {
    if (signal.aborted) return
    if (append) {
      page = requestedPage - 1
      $('#more').hidden = false
    }
    // Nothing to browse until a source of titles is set up: trying again only helps after that
    const unconfigured = err instanceof ApiError && err.status === 404
    setError(status, {
      title: unconfigured ? "Explore isn't set up yet" : "Explore couldn't load",
      message: err instanceof Error ? err.message : String(err),
      retry: () => {
        if (append) page++
        load({ append }).catch(console.error)
      },
    })
    if (unconfigured) status.querySelector('.retry')?.before(el('a', { className: 'button primary', href: '/settings#sources', textContent: 'Configure' }))
  }
}

async function loadLatest (): Promise<void> {
  const signal = beginLatest()
  const list = await api<LatestRelease[]>(`/api/explore/latest?type=${filters.type}`, { signal }).catch(() => [])
  if (signal.aborted) return
  fill($('#latest ul'), ...list.map(r => {
    // Matched releases read as "Show · S02E05"; unmatched ones keep their release name
    const name = r.title ? [r.title.title, r.episode].filter(Boolean).join(' · ') : r.name
    return releaseRow({ ...r, name, episode: null }, urls.torrent(r.infoHash, { title: r.name }), { meta: [r.publishedAt && timeAgo(Date.parse(r.publishedAt))] })
  }))
  $('#latest').hidden = !list.length
}

/** Counts arrive separately (they can take a while), so the tiles don't wait for them. */
async function loadFacets (q: URLSearchParams): Promise<void> {
  const signal = beginFacets()
  facets = null
  facetsFailed = false
  showFilters()
  const answer = await api<ExploreFacets>(`/api/explore/facets?${q}`, { signal }).catch(() => null)
  if (signal.aborted) return
  facets = answer
  facetsFailed = !answer
  if (answer) {
    known = answer
    remember('genres', { ...genreNames(), ...Object.fromEntries(answer.genres.flatMap(g => g.label ? [[String(g.value), g.label]] : [])) })
  }
  showFilters()
}

/**
 * Changes filters and reloads. Each change is its own history entry, so Back steps back through the filters
 * (and then off Explore) instead of leaving with every choice lost; reload and shared links keep them too.
 */
function apply (changes: Partial<Filters>, { push = true } = {}): void {
  const typeChanged = changes.type !== undefined && changes.type !== filters.type
  filters = { ...filters, ...changes }
  if (typeChanged) {
    filters = { ...filters, genre: changes.genre ?? '', year: changes.year ?? '', res: changes.res ?? '' } // genres differ between content types
    beginFacets() // drop the previous type's counts if they arrive late
    facets = known = null
  }
  if (push) url.set(filters, { push: true })
  showFilters()
  load().catch(console.error)
  if (typeChanged) loadLatest().catch(console.error)
}

// Back and Forward between filter entries: show what that URL asks for
url.onChange(state => { apply(state, { push: false }) })

showFilters()
clear.addEventListener('click', () => { apply({ genre: '', year: '', res: '' }) })
$('#more').addEventListener('click', () => { page++; load({ append: true }).catch(console.error) })

load().catch(console.error)
loadLatest().catch(console.error)
