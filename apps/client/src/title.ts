// A title from Explore, /title/<type>/<source>/<id>?title=&year=&play=&res=&size=&sort=: what it is, and its
// releases.
import './lib/topbar.ts'
import type { ExploreRelease, TitleResponse } from '@magplay/api-contract'
import { api } from './lib/api.ts'
import { requireElement, count, el, fill, posterTile, releaseRow, setError, setStatus } from './lib/ui.ts'
import { urls } from './lib/urls.ts'
import { returnTarget, sessionReturns } from './lib/back.ts'
import { device, onDeviceChange } from './lib/device.ts'
import { applyFilters, isFiltered, parseFilters } from './lib/filters.ts'
import { estimate } from './lib/playback-badge.ts'
import { NO_FILTERS, releaseFilters } from './lib/release-filters.ts'
import { urlState } from './lib/url-state.ts'

const [, , type = '', source = '', id = ''] = location.pathname.split('/')
// The title and year stay in the URL beside the filters, which replace its history entry
const url = urlState({
  title: { default: '' },
  year: { default: '' },
  play: { default: '' },
  res: { default: '' },
  size: { default: '' },
  sort: { default: 'seeders' },
})
const params = new URLSearchParams(location.search)
const status = requireElement('#status', HTMLParagraphElement)

// Back to Explore with its filters (or the search) when we came from it, also after opening a release and playing it;
// otherwise to Explore for this type
const back = returnTarget(location.pathname, document.referrer, location.origin, sessionReturns(), { label: '← Explore', href: urls.explore({ type: type === 'tv_show' ? type : '' }) })
if (!back) throw new Error('Expected an Explore fallback')
Object.assign(requireElement('#back', HTMLAnchorElement), { href: back.href, textContent: back.label })
if (back.history) requireElement('#back', HTMLAnchorElement).addEventListener('click', e => { e.preventDefault(); history.back() })

const LINK_NAMES: Record<string, string> = { imdb: 'IMDb', tmdb: 'TMDB', tvdb: 'TheTVDB' }

/** Least work to play it first; a release that may play ranks above one that can't. */
function rank (release: ExploreRelease): number {
  const result = estimate(release)
  if (result.outcome === 'yes') return result.how === 'direct' ? 0 : result.how === 'remux' ? 1 : 2
  return result.outcome === 'unknown' ? 3 : 4
}
const playsWithoutReencoding = (release: ExploreRelease): boolean => rank(release) < 2

/** Most seeded first, the same order as Explore's "Most seeded" and the seeders on its tile. */
const bySeeders = (releases: ExploreRelease[]): ExploreRelease[] => releases.toSorted((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0))
/** The release that takes this device the least work, breaking ties by seeders. */
const bestOf = (releases: ExploreRelease[]): ExploreRelease | undefined =>
  // A film's soundtrack is not its best release; an album's releases are all audio
  releases.filter(r => type === 'music' || type === 'audiobook' || !r.format.audioOnly).toSorted((a, b) => rank(a) - rank(b) || (b.seeders ?? 0) - (a.seeders ?? 0))[0]

/** What Best release chose and why, since it isn't always the top of the list. */
function bestNote (best: ExploreRelease, hidden: boolean): string {
  const seeders = count(best.seeders ?? 0, 'seeder')
  const why = playsWithoutReencoding(best)
    ? `Best release: the lowest-effort one that looks playable ${best.format.audioOnly ? 'here' : 'without re-encoding video'} (${seeders}).`
    : rank(best) === 2 ? `Best release: one the server can re-encode to play here (${seeders}).` : `Best release: the most seeded one (${seeders}).`
  return hidden ? `${why} The filters hide it below.` : why
}

function renderHeader (t: TitleResponse, best: ExploreRelease | undefined, bestHidden: boolean): HTMLElement[] {
  const query = [t.title, t.year].filter(Boolean).join(' ')
  return [
    posterTile(t.title, 'large'),
    el('div', { className: 'about' },
      el('h1', {}, t.title, t.year != null && el('span', { className: 'year', textContent: ` ${t.year}` })),
      el('p', { className: 'meta' },
        [t.rating && `★ ${t.rating}`, t.runtime && `${t.runtime} min`, t.genres.join(', ')].filter(Boolean).join(' · '),
        ...t.links.flatMap(l => {
          const name = LINK_NAMES[l.source]
          return name ? [' · ', el('a', { href: l.url, textContent: name, target: '_blank', rel: 'noopener noreferrer' })] : []
        })),
      t.overview && el('p', { className: 'overview', textContent: t.overview }),
      el('p', { className: 'actions' },
        best && el('a', { className: 'button primary', href: urls.torrent(best.infoHash, { title: best.name }), title: best.name },
          playsWithoutReencoding(best) ? '▶ Best release' : 'Open best release'),
        el('a', { className: 'button', href: urls.search(query), textContent: 'Search all sources' })),
      best && el('p', { className: 'meta best-note', textContent: bestNote(best, bestHidden) })),
  ]
}

/** The loaded title; null until it arrives. */
let loaded: TitleResponse | null = null
const filtersRow = requireElement('#filters', HTMLDivElement)
const clear = requireElement('#clear', HTMLButtonElement)
const narrow = releaseFilters(changes => { url.set(changes); showReleases() })
filtersRow.prepend(...narrow.buttons) // before Clear filters
clear.addEventListener('click', () => { url.set(NO_FILTERS); showReleases() })

/** The header and the releases that pass the filters. */
function showReleases (): void {
  const t = loaded
  if (!t) return
  const releases = bySeeders(t.releases)
  const best = bestOf(releases)
  const filters = parseFilters(url.get())
  const shown = applyFilters(releases, filters, device())
  const filtered = isFiltered(filters)
  fill(requireElement('#header', HTMLDivElement), ...renderHeader(t, best, !!best && !shown.includes(best)))
  narrow.update(releases, filters, device())
  const matches = requireElement('#matches', HTMLParagraphElement)
  if (!shown.length && filtered) setStatus(matches, 'No releases match these filters.', 'empty')
  else setStatus(matches, filtered ? `${shown.length} of ${count(releases.length, 'release')}` : '')
  clear.hidden = !filtered
  fill(requireElement('#releases ul', HTMLUListElement), ...shown.map(r => releaseRow(r, urls.torrent(r.infoHash, { title: r.name }), {
    extra: [r === best && el('span', { className: 'badge good', textContent: 'best' })],
  })))
}
onDeviceChange(showReleases)

async function load (): Promise<void> {
  const title = params.get('title') || 'Title'
  document.title = `${title} · magplay`
  fill(requireElement('#header', HTMLDivElement), posterTile(title, 'large'), el('div', { className: 'about' }, el('h1', { textContent: title })))
  setStatus(status, 'Finding releases…', 'busy')
  let t: TitleResponse
  try {
    t = await api<TitleResponse>(`/api/title/${type}/${source}/${id}?${new URLSearchParams({ title, ...(params.get('year') && { year: params.get('year')! }) })}`)
  } catch (err) {
    setError(status, { title: "Couldn't find releases", message: err instanceof Error ? err.message : String(err), retry: () => { load().catch(console.error) } })
    return
  }
  setStatus(status, '')
  loaded = t
  requireElement('#releases h2', HTMLHeadingElement).textContent = count(t.releases.length, 'release')
  showReleases()
  // There were more than the server reads, so this list may be incomplete
  fill(requireElement('#releases .truncated', HTMLParagraphElement), ...(t.truncated
    ? ['These are only its most seeded releases. ', el('a', { href: urls.search([t.title, t.year].filter(Boolean).join(' ')), textContent: 'Search all sources' }), ' for the rest.']
    : []))
  requireElement('#releases', HTMLElement).hidden = false
}

load().catch(console.error)
