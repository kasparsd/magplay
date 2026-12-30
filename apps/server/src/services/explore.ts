import { noopLogger, noopMetrics, observeJob } from '@magplay/observability'
import type { Logger, Metrics } from '@magplay/observability'
// Explore: the built-in index's titles, or BitMagnet's when that is off, behind a short cache and with the query parameters checked.
import { NotBitmagnet, SearchTimeout, createBitmagnetBrowser, isContentType } from '@magplay/indexers'
import type { TitleBrowser, BrowseOptions, ContentType, FacetFilter } from '@magplay/indexers'
import type { ExploreFacets, ExploreResponse, LatestRelease, TitleResponse } from '@magplay/api-contract'
import { HttpError } from '../http/errors.ts'

const FACETS_TTL = 15 * 60_000
const FACETS_TIMEOUT_MS = 120_000
const CACHE_LIMIT = 200

export interface ExploreOptions {
  /** The built-in index, which is used whenever it is on and has IMDb's titles; null otherwise. */
  builtIn?: () => TitleBrowser | null
  logger?: Logger
  metrics?: Metrics
  /** Where BitMagnet may be, read when the service is (re)built; the first that answers as BitMagnet is used. */
  urls: () => string[]
  timeoutMs: () => number
  /** Whether adult content may be browsed. */
  showAdult?: () => boolean
  /** Replaceable for tests. */
  createBrowser?: (url: string) => TitleBrowser
}

export type ExploreParams = Required<Pick<BrowseOptions, 'type' | 'sort' | 'page'>> & Omit<FacetFilter, 'type'>

export interface Explore {
  /** Explore's query parameters, checked: type, genre, year, res, sort, page. */
  params: (query: URLSearchParams) => ExploreParams
  browse: (params: ExploreParams) => Promise<ExploreResponse>
  facets: (params: ExploreParams) => Promise<ExploreFacets>
  latest: (params: ExploreParams) => Promise<LatestRelease[]>
  title: (type: string, source: string, id: string, query: URLSearchParams) => Promise<TitleResponse>
  /** Starts over after the built-in index was switched or BitMagnet's address changed, clearing the cache and warming the counts again. */
  rebuild: () => void
  /** BitMagnet's counts for the unfiltered tabs take a while on a big index, so start them early. */
  warm: () => void
  /** Cached answers, for the Debug page. */
  cacheStats: () => { used: number, limit: number }
}

const MOST_VALUES = 50

/** A comma-separated filter, checked, without duplicates and sorted so the same choice is one cache entry. */
function list<T extends string | number> (value: string | null, parse: (value: string) => T | null): T[] | undefined {
  if (!value) return undefined
  const values = [...new Set(value.split(','))]
  const parsed = values.map(parse)
  if (values.length > MOST_VALUES || parsed.includes(null)) throw new HttpError(400, 'Bad filter')
  return (parsed as T[]).sort()
}

const unavailable = (): HttpError => new HttpError(404, 'Explore needs the built-in index with films and series from IMDb. Turn both on in Settings → Sources, or enter BitMagnet\'s address there.')

/** The first address that answers as BitMagnet, or null when none is. Throws when one that may be couldn't be reached. */
export async function findBitmagnet<T extends Pick<TitleBrowser, 'check'>> (urls: readonly string[], createBrowser: (url: string) => T, signal: AbortSignal): Promise<T | null> {
  const checks = urls.map(async url => {
    const browser = createBrowser(url)
    await browser.check({ signal })
    return browser
  })
  try {
    return await Promise.any(checks)
  } catch (err) {
    const unreachable = ((err as AggregateError).errors as Error[]).find(e => !(e instanceof NotBitmagnet))
    if (!unreachable) return null
    throw unreachable
  }
}

export function createExplore ({ builtIn = () => null, urls, timeoutMs, logger = noopLogger, metrics = noopMetrics, showAdult, createBrowser = u => createBitmagnetBrowser({ url: u, showAdult: showAdult ?? (() => false) }) }: ExploreOptions): Explore {
  const showAdultFn = showAdult ?? (() => false)
  let candidates: string[] = []
  let browser: Promise<TitleBrowser> | null = null
  // Explore answers are cached briefly: browsing goes back and forth over the same filters
  const cache = new Map<string, { at: number, value: Promise<unknown> }>()

  function build (): void {
    candidates = urls()
    browser = null
    cache.clear()
  }
  build()

  function cached<T> (key: string, load: () => Promise<T>, ttl = 60_000): Promise<T> {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < ttl) return hit.value as Promise<T>
    const value: Promise<T> = observeJob(logger, metrics, 'explore', async () => await load()).catch((err: unknown) => {
      // A rebuild may have put a newer answer under this key
      if (cache.get(key)?.value === value) cache.delete(key)
      throw err
    })
    cache.set(key, { at: Date.now(), value })
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
    return value
  }

  /** BitMagnet, looked for on first use. Only a find is kept, so one that starts later is still found. */
  function ready (): Promise<TitleBrowser> {
    const index = builtIn()
    if (index) return Promise.resolve(index)
    if (browser) return browser
    const search = findBitmagnet(candidates, createBrowser, AbortSignal.timeout(timeoutMs())).then(found => {
      if (!found) throw unavailable()
      return found
    }, (err: unknown) => {
      throw err instanceof Error && err.name === 'TimeoutError' ? new SearchTimeout('BitMagnet took too long to answer. Try again in a moment.', { cause: err }) : err
    })
    browser = search
    search.catch(() => { if (browser === search) browser = null })
    return search
  }
  const signal = (ms = timeoutMs()): { signal: AbortSignal } => ({ signal: AbortSignal.timeout(ms) })

  function loadFacets ({ type, genre, year, resolution }: FacetFilter & { type: ContentType }): Promise<ExploreFacets> {
    const filter = { type, genre, year, resolution }
    return cached(`facets:${JSON.stringify(filter)}`, async () => await (await ready()).facets(filter, signal(FACETS_TIMEOUT_MS)), FACETS_TTL)
  }

  function warm (): void {
    if (builtIn() || !candidates.length) return
    for (const type of ['movie', 'tv_show'] as const) {
      loadFacets({ type }).catch(() => {})
    }
  }

  return {
    params (query) {
      if (!builtIn() && !candidates.length) throw unavailable()
      const type = query.get('type') || 'movie'
      if (!isContentType(type)) throw new HttpError(400, 'type must be a known content type')
      if (type === 'xxx' && !showAdultFn()) throw new HttpError(403, 'Adult content is disabled in Settings')
      const genre = list(query.get('genre'), value => /^[\w:.-]+$/.test(value) ? value : null)
      const year = list(query.get('year'), value => /^\d{1,4}$/.test(value) ? Number(value) : null)
      const resolution = list(query.get('res'), value => /^V\d+p$/.test(value) ? value : null)
      return { type, genre, year, resolution, sort: query.get('sort') === 'added' ? 'added' : 'seeders', page: Math.max(1, Number(query.get('page')) || 1) }
    },
    browse (p) {
      return cached(JSON.stringify(p), async () => await (await ready()).browse(p, signal()))
    },
    facets: p => loadFacets(p),
    latest ({ type }) {
      return cached(`latest:${type}`, async () => await (await ready()).latest({ type }, signal()))
    },
    async title (type, source, id, query) {
      if (!isContentType(type)) throw new HttpError(400, 'type must be a known content type')
      if (type === 'xxx' && !showAdultFn()) throw new HttpError(403, 'Adult content is disabled in Settings')
      const t = await cached(`title:${type}:${source}:${id}`, async () =>
        await (await ready()).title({ type, source, id, title: query.get('title'), year: query.get('year') }, signal()))
      if (!t) throw new HttpError(404, 'No releases of this title found any more.')
      return t
    },
    rebuild () {
      build()
      warm()
    },
    warm,
    cacheStats: () => ({ used: cache.size, limit: CACHE_LIMIT }),
  }
}
