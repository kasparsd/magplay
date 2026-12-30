// The search page, /?q=…&cat=…&play=…&res=…&size=…&sort=…: results from every source, each linking to its torrent page.
import './lib/topbar.ts'
import type { StatusCheck, RecentList, RecentResponse, SearchResponse, SearchResult, SourceReport } from '@magplay/api-contract'
import { asMagnet } from '@magplay/release-info'
import { api } from './lib/api.ts'
import { createCache, sessionStore, takeLatest } from './lib/resource.ts'
import { device, onDeviceChange } from './lib/device.ts'
import { filterMenu } from './lib/filter-menu.ts'
import { applyFilters, isFiltered, parseFilters } from './lib/filters.ts'
import { NO_FILTERS, releaseFilters } from './lib/release-filters.ts'
import { watchHistory } from './lib/history.ts'
import { builtInOffer } from './lib/builtin-offer.ts'
import { trackName } from './lib/naming.ts'
import { emptyIndexNote, hasSources } from './lib/search-prompt.ts'
import { clearWithUndo } from './lib/undo.ts'
import { onStatus } from './lib/status-menu.ts'
import { $, el, episodeLabel, fill, formatClock, formatTimeLeft, releaseRow, rememberSearch, requireElement, setError, setStatus, timeAgo } from './lib/ui.ts'
import { urlState } from './lib/url-state.ts'
import { baseName, urls } from './lib/urls.ts'

const CATEGORIES = [
  { value: '', label: 'All' }, { value: '2000', label: 'Movies' }, { value: '5000', label: 'TV' }, { value: '3000', label: 'Audio' },
  { value: '4000', label: 'Software' }, { value: '7000', label: 'Books' }, { value: '8000', label: 'Other' },
]
const url = urlState({
  q: { default: '' },
  cat: { default: '', values: CATEGORIES.map(c => c.value) },
  play: { default: '' },
  res: { default: '' },
  size: { default: '' },
  sort: { default: 'seeders' },
})
// Per tab, so Back from a torrent page shows the same results at once instead of searching again
const cache = createCache(sessionStore())
const beginSearch = takeLatest()
const form = requireElement('#search', HTMLFormElement)
const query = form.elements.namedItem('q') as HTMLInputElement
const status = $('#status')
const results = $('#results')
const clear = requireElement('#clear', HTMLButtonElement)
/** The results on show; null while searching and on the home page. */
let found: SearchResponse | null = null
/** The latest status checks. */
let checks: StatusCheck[] = []
/** Where having no search source matters now: the home page, or a search that failed. */
let stuck = false
const offer = builtInOffer($('#builtin-offer'), () => {
  const { q, cat } = url.get()
  // The failed search has something to ask now
  if (q) runSearch(q, cat).catch(console.error)
})

// Category asks the sources again; the other filters narrow what they returned
const category = filterMenu({ name: 'Category', neutral: '', onChange: ([cat = '']) => { changeCategory(cat) } })
const narrow = releaseFilters(changes => { url.set(changes); showResults() })
$('#filters').prepend(category.button, ...narrow.buttons) // before Clear filters

/** A magnet link or info hash opens one torrent instead of searching the sources. */
const isMagnet = (q: string): boolean => asMagnet(q) !== null

/** One result. Where it came from is only worth a line when more than one source is configured. */
function renderResult (item: SearchResult, sourceCount: number): HTMLLIElement {
  const href = urls.torrent(item.infoHash, { title: item.title, link: item.linkId, magnet: item.magnet })
  return releaseRow({ ...item, name: item.title }, href, { note: sourceCount > 1 ? item.sources.join(', ') : null })
}

/** One chip per answering source with its count, and a readable line for each one that failed. */
function renderSources (sources: SourceReport[], retry: () => void): void {
  fill($('#sources'), ...(sources.length > 1
    ? sources.flatMap(s => s.ok ? [el('span', { className: 'chip', textContent: `${s.name} ${s.count}`, title: `${s.count} results in ${(s.ms / 1000).toFixed(1)} s` })] : [])
    : []))
  const failed = sources.flatMap(s => s.ok ? [] : [s])
  fill($('#source-errors'), ...failed.map(s => el('li', {}, el('strong', { textContent: s.name }), `: ${s.error}`)),
    failed.length > 0 && el('li', {}, el('button', { type: 'button', className: 'retry', textContent: 'Search again', onclick: retry })))
}

/** The results that pass the filters, with the count, the filters' choices and any source that held some back. */
function showResults (): void {
  if (!found) return
  const { results: items, sources } = found
  const filters = parseFilters(url.get())
  const shown = applyFilters(items, filters, device())
  const filtered = isFiltered(filters)
  const total = `${items.length} result${items.length === 1 ? '' : 's'}`
  if (!items.length) setStatus(status, emptyIndexNote(sources, checks) ?? 'Nothing found.', 'empty')
  else if (!shown.length) setStatus(status, 'No results match these filters.', 'empty')
  else setStatus(status, filtered ? `${shown.length} of ${total}` : total)
  clear.hidden = !filtered || !items.length
  narrow.update(items, filters, device())
  narrow.setDisabled(false)
  const held = sources.flatMap(s => s.ok && s.truncated ? [s.name] : [])
  $('#limit').textContent = held.length ? `Only the first 100 results ${held.length === 1 ? 'from' : 'from each of'} ${held.join(', ')} are included. A more specific search finds others.` : ''
  fill(results, ...shown.map(item => renderResult(item, sources.length)))
  results.hidden = !shown.length
}

function show (response: SearchResponse, retry: () => void): void {
  found = response
  renderSources(response.sources, retry)
  showResults()
}

addEventListener('pagehide', () => { try { sessionStorage.setItem('lastScroll', String(scrollY)) } catch {} })

/** A new search always asks the sources; Back and Forward reuse the tab's results from the last 3 minutes. */
async function runSearch (q: string, cat: string, { restore = false } = {}): Promise<void> {
  const signal = beginSearch()
  const key = `search:${q}|${cat}`
  const retry = (): void => { runSearch(q, cat).catch(console.error) }
  found = null
  stuck = false
  offer.reset()
  $('#toolbar').hidden = false
  // A magnet link or info hash is one result, never filtered away
  $('#filters').hidden = isMagnet(q)
  category.update({ options: CATEGORIES, selected: [cat] })
  narrow.setDisabled(true)
  clear.hidden = true
  $('#limit').textContent = ''
  $('#recent').hidden = true
  setStatus(status, 'Searching…', 'busy')
  fill($('#sources'))
  fill($('#source-errors'))
  results.hidden = true
  if (!restore) cache.invalidate(key)
  try {
    const data = await cache.get(key, s => api<SearchResponse>(`/api/search?${new URLSearchParams({ q, cat })}`, { signal: s }), { staleMs: 180_000, signal })
    show(data, retry)
    if (restore) try { scrollTo(0, Number(sessionStorage.getItem('lastScroll')) || 0) } catch {}
  } catch (err) {
    if (signal.aborted) return
    setError(status, { title: 'Search failed', message: err instanceof Error ? err.message : String(err), retry })
    stuck = true
    offerWhenStuck()
  }
}

/** A new query is a new history entry, so Back returns to the previous search, and starts unfiltered. */
function submit (): void {
  const q = query.value.trim()
  if (!q) return
  rememberSearch(q)
  const current = url.get()
  // A magnet link or info hash isn't narrowed, so a category chosen earlier doesn't ride along
  const changed = current.q !== q
  url.set({ q, ...(changed && { ...NO_FILTERS, sort: 'seeders' }), ...(isMagnet(q) && { cat: '' }) }, { push: changed })
  runSearch(q, url.get().cat).catch(console.error)
}
/** Switching category searches again straight away and replaces the history entry. */
function changeCategory (cat: string): void {
  url.set({ cat })
  const { q } = url.get()
  if (q) runSearch(q, cat).catch(console.error)
}
form.addEventListener('submit', e => { e.preventDefault(); submit() })
clear.addEventListener('click', () => { url.set(NO_FILTERS); showResults() })
onDeviceChange(showResults)

/** False once the server says no source is configured, so the help doesn't promise keyword search. */
let canSearch = true

/** What to do on a home page with nothing opened yet. */
function homeHelp (): HTMLParagraphElement {
  const explore = el('a', { href: urls.explore(), textContent: 'explore films and series' })
  const start = canSearch
    ? ['Search every configured source, paste a magnet link or info hash, or ', explore]
    : ['Paste a magnet link or info hash, ', el('a', { href: '/settings#sources', textContent: 'add a source' }), ' to search by keyword, or ', explore]
  return el('p', { className: 'help' }, ...start, '. Torrents you open are listed here.')
}
const offerWhenStuck = (): void => { offer.want(stuck && !canSearch) }
onStatus(status => {
  if (!status.reachable) return
  checks = status.checks
  if (found && !found.results.length) showResults()
  if (canSearch === hasSources(checks)) return
  canSearch = !canSearch
  document.querySelector('#recent .help')?.replaceWith(homeHelp())
  offerWhenStuck()
})

const history = watchHistory

type Watching = RecentResponse['continueWatching'][number]
type Opened = RecentResponse['recent'][number]

const fileName = (file: { name: string, season: number | null, episode: number | null, isAudio: boolean }): string =>
  file.isAudio ? trackName(file) : episodeLabel(file) || baseName(file.name)

/** The ✕ that takes a torrent off the home page; its position and files are kept. */
function removeButton (ih: string, name: string): HTMLButtonElement {
  const button = el('button', { type: 'button', className: 'remove', textContent: '✕', title: 'Remove from this page until opened again', ariaLabel: `Remove ${name} from this list` })
  button.addEventListener('click', () => {
    // Keyboard users stay where they were: on the row that moved up into this one's place
    const index = [...document.querySelectorAll('#recent button.remove')].indexOf(button)
    button.disabled = true
    clearWithUndo(`Removed ${name}`, () => history.remove({ infoHash: ih }), async () => {
      await showRecent()
      const buttons = document.querySelectorAll<HTMLButtonElement>('#recent button.remove')
      buttons[Math.min(index, buttons.length - 1)]?.focus()
    }).finally(() => { button.disabled = false }).catch(console.error)
  })
  return button
}

/** One tap plays; the name opens the files. */
function watchingRow (t: Watching): HTMLLIElement {
  const { next } = t
  const name = t.name ?? t.infoHash
  // A season pack's own name can name a season; the line below says which episode
  const episode = episodeLabel(next)
  const { isAudio } = next
  const track = isAudio ? trackName(next) : ''
  // A short track carries on from its start: it was playing, so it isn't "next"
  const resume = next.position > 0 || (isAudio && !next.after)
  const what = resume
    ? [track || episode, next.position && (next.duration ? formatTimeLeft(next.duration - next.position) : `at ${formatClock(next.position)}`), timeAgo(next.at)]
    : [`Next: ${fileName(next)}`, next.after && `${isAudio ? 'played' : 'watched'} ${fileName(next.after)} ${timeAgo(next.at)}`]
  const watched = el('span')
  if (next.position && next.duration) watched.style.width = `${(next.position / next.duration * 100).toFixed(1)}%`
  return el('li', { className: 'watching' },
    el('a', { className: 'resume', href: urls.play(t.infoHash, next), textContent: '▶', title: resume ? 'Resume' : 'Play', ariaLabel: `${resume ? 'Resume' : 'Play'} ${[name, track || episode].filter(Boolean).join(' ')}` }),
    el('div', { className: 'main' },
      el('a', { className: 'title', href: urls.torrent(t.infoHash, { title: t.name }), textContent: name }),
      el('div', { className: 'meta', textContent: what.filter(Boolean).join(' · ') }),
      next.position > 0 && next.duration !== null && el('div', { className: 'watched', ariaHidden: 'true' }, watched)),
    removeButton(t.infoHash, name))
}

function openedRow (t: Opened): HTMLLIElement {
  const name = t.name ?? t.infoHash
  const row = releaseRow({ ...t, name, size: t.length }, urls.torrent(t.infoHash, { title: t.name }), {
    note: [
      t.played ? `last played ${fileName(t.played)}, ${timeAgo(t.played.at)}` : `opened ${timeAgo(t.lastUsed)}`,
      `${t.length ? Math.round((t.onDisk / t.length) * 100) : 0}% on the server`,
    ].join(' · '),
  })
  row.append(removeButton(t.infoHash, name))
  return row
}

/** Rows of a home list shown before Show more. */
const HOME_ROWS = 10
/** Lists shown in full, so removing a row doesn't fold them again. */
const unfolded = new Set<RecentList>()

/** A titled list with Clear all. */
function homeList (title: string, list: RecentList, rows: HTMLLIElement[]): Node[] {
  if (!rows.length) return []
  const button = el('button', { type: 'button', className: 'button quiet', textContent: 'Clear all', ariaLabel: `Clear all: ${title}` })
  button.addEventListener('click', () => {
    button.disabled = true
    clearWithUndo(`Cleared ${title}`, () => history.remove({ list }), showRecent).finally(() => { button.disabled = false }).catch(console.error)
  })
  const head = el('div', { className: 'list-head' }, el('h2', { textContent: title }), button)
  if (unfolded.has(list) || rows.length <= HOME_ROWS) return [head, el('ul', {}, ...rows)]
  const shown = el('ul', {}, ...rows.slice(0, HOME_ROWS))
  const more = el('button', { type: 'button', className: 'button', textContent: 'Show more', ariaLabel: `Show more: ${title}` })
  const actions = el('p', { className: 'actions' }, more)
  more.addEventListener('click', () => {
    unfolded.add(list)
    shown.append(...rows.slice(HOME_ROWS))
    actions.remove()
    rows[HOME_ROWS]!.querySelector('a')?.focus() // the button that had focus is gone
  })
  return [head, shown, actions]
}

/** The home page: what to carry on with, then other torrents in the cache. */
async function showRecent (): Promise<void> {
  const signal = beginSearch() // a search started meanwhile wins
  found = null
  stuck = false
  offer.reset()
  $('#toolbar').hidden = true
  fill($('#sources'))
  fill($('#source-errors'))
  results.hidden = true
  const lists = await history.lists(signal).catch(() => null)
  if (signal.aborted) return
  const sections = [
    ...homeList('Continue', 'continue', (lists?.continueWatching ?? []).map(watchingRow)),
    ...homeList('Recently opened', 'recent', (lists?.recent ?? []).map(openedRow)),
  ]
  fill($('#recent'), ...(sections.length ? sections : [homeHelp()]))
  $('#recent').hidden = false
  stuck = true
  offerWhenStuck()
}

/** Shows what the URL says: a search, or the home page. */
function fromUrl ({ restore = false } = {}): void {
  const { q, cat } = url.get()
  query.value = q
  if (!q) {
    // Only the empty home page puts the cursor in the search box; results and Back leave focus alone
    if (!restore) query.focus()
    showRecent().catch(console.error)
    return
  }
  rememberSearch(q)
  runSearch(q, cat, { restore }).catch(console.error)
}

// The search lives in the URL, so reload, Back and links from other pages all work
const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
fromUrl({ restore: navigation?.type === 'back_forward' })
url.onChange(() => { fromUrl({ restore: true }) })
// A home page kept for Back would still list positions from before the video played
addEventListener('pageshow', e => { if (e.persisted && !url.get().q) showRecent().catch(console.error) })
