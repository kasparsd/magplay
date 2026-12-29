// The Torznab and REST APIs.

import http from 'node:http'
import { CATEGORIES, caps, error, feed, iso8601, magnet } from './torznab.ts'
import type { Hash, SearchPage, SearchQuery, Torrent } from 'magdex'

const now = (): number => Math.floor(Date.now() / 1000)

/** What the API needs from the index; the real store and the tests implement it. */
export interface Api {
  search: (q: SearchQuery) => Promise<SearchPage>
  get: (hash: Hash) => Promise<Torrent | null>
  status: () => Promise<Record<string, unknown>>
  /** Hashes just returned to a client whose counts are old. */
  refresh: (hashes: Hash[]) => void
}

const MAX_LIMIT = 100
const MAX_OFFSET = 1_000_000
const MAX_QUERY_CHARS = 500
const CONCURRENT_SEARCHES = 4
const SEARCH_WAIT_MS = 10_000
const STALE_AFTER = 24 * 3600

// Searches for one particular work that we can't look up: the newest torrents would be wrong matches.
const LOOKUPS = ['imdbid', 'tmdbid', 'tvdbid', 'tvmazeid', 'traktid', 'doubanid', 'rid', 'artist', 'album', 'author', 'title']

// The categories each search function covers when the client names none.
const FUNCTIONS = new Map<string, number[]>([
  ['search', []],
  ['tvsearch', [5000]],
  ['tv-search', [5000]],
  ['movie', [2000]],
  ['movie-search', [2000]],
  ['music', [3000]],
  ['music-search', [3000]],
  ['audio', [3000]],
  ['audio-search', [3000]],
  ['book', [7000, 3030]],
  ['book-search', [7000, 3030]],
])

const XML = 'application/xml'

interface Reply {
  status?: number
  type: string
  body: string
  /** Torrents in the body, to be counted again if their counts are old. */
  returned?: Torrent[]
}

const json = (value: unknown, status = 200): Reply => ({ status, type: 'application/json', body: JSON.stringify(value) })
const xml = (body: string, status = 200): Reply => ({ status, type: XML, body })
const failed = (message: string, status: number): Reply => json({ error: message }, status)

class Busy extends Error {}

/** A parameter that is present and not empty. */
const param = (params: Map<string, string>, name: string): string | undefined => params.get(name)?.trim() || undefined

const text = (params: Map<string, string>): string =>
  Array.from(param(params, 'q') ?? '').slice(0, MAX_QUERY_CHARS).join('')

/** An unsigned decimal number no larger than `max`. */
function integer (value: string | undefined, max = 2 ** 64): number | undefined {
  if (value === undefined || !/^\+?\d+$/.test(value)) return
  const n = Number(value)
  return n <= max ? n : undefined
}

const category = (value: string): number | undefined => integer(value.trim(), 0xffff)

/** The ids we have among those asked for; null when ids were asked for and we have none of them. */
function known (ids: number[]): number[] | null {
  const list = ids.filter(id => CATEGORIES.has(id))
  return list.length ? list : null
}

/** "S01E02", "S01", or for daily shows (season=2024, ep=01/02) the date's words. */
function episode (season: string | undefined, ep: string | undefined): string | undefined {
  const number = (value: string) => integer(value, 0xffff_ffff)
  const pad = (n: number) => String(n).padStart(2, '0')
  const s = season === undefined ? undefined : number(season.replace(/^[sS]+/, ''))
  if (s === undefined) return
  if (ep === undefined) return `S${pad(s)}`
  const slash = ep.indexOf('/')
  if (slash >= 0) {
    const month = number(ep.slice(0, slash))
    const day = number(ep.slice(slash + 1))
    return month === undefined || day === undefined ? undefined : `${s} ${pad(month)} ${pad(day)}`
  }
  const e = number(ep.replace(/^[eE]+/, ''))
  return e === undefined ? `S${pad(s)}` : `S${pad(s)}E${pad(e)}`
}

/** Null when the answer is known to be empty without searching. */
function torznabQuery (params: Map<string, string>, fn: string, implied: number[]): SearchQuery | null {
  const list = param(params, 'cat')
  const categories = list === undefined
    ? implied
    : known(list.split(',').map(category).filter(id => id !== undefined))
  if (!categories) return null
  let query = text(params)
  if (!query && LOOKUPS.some(name => param(params, name))) return null
  if (fn === 'tvsearch' || fn === 'tv-search') {
    const suffix = episode(param(params, 'season'), param(params, 'ep'))
    if (suffix) query = query ? `${query} ${suffix}` : suffix
  }
  return {
    text: query,
    categories,
    sort: query ? 'seeders' : 'added',
    limit: Math.min(Math.max(integer(param(params, 'limit')) ?? MAX_LIMIT, 1), MAX_LIMIT),
    offset: Math.min(integer(param(params, 'offset')) ?? 0, MAX_OFFSET),
  }
}

/** Null when the answer is known to be empty without searching; a string says what is wrong. */
function restQuery (params: Map<string, string>): SearchQuery | string | null {
  const number = (name: string, fallback: number) => {
    const value = param(params, name)
    return value === undefined ? fallback : integer(value)
  }
  const limit = number('limit', MAX_LIMIT)
  if (limit === undefined) return 'limit must be a number'
  const offset = number('offset', 0)
  if (offset === undefined) return 'offset must be a number'
  const sort = param(params, 'sort') ?? 'seeders'
  if (sort !== 'seeders' && sort !== 'added') return 'sort must be seeders or added'
  let categories: number[] = []
  const list = param(params, 'cat')
  if (list !== undefined) {
    const ids = list.split(',').map(category)
    if (!ids.every(id => id !== undefined)) return 'cat must be a list of category ids'
    const found = known(ids)
    if (!found) return null
    categories = found
  }
  return {
    text: text(params),
    categories,
    sort,
    limit: Math.min(Math.max(limit, 1), MAX_LIMIT),
    offset: Math.min(offset, MAX_OFFSET),
  }
}

const itemJson = (t: Torrent) => ({
  infoHash: t.hash,
  infoHashV2: t.hashV2,
  name: t.name,
  size: t.size,
  files: t.files,
  videos: t.contents?.videos ?? null,
  largestVideo: t.contents?.largestVideo ?? null,
  subtitles: t.contents?.subtitles ?? null,
  programs: t.contents?.programs ?? null,
  category: t.category,
  seeders: t.swarm?.seeders ?? null,
  leechers: t.swarm?.leechers ?? null,
  added: iso8601(t.added),
  checked: t.checked === 0 ? null : iso8601(t.checked),
  magnet: magnet(t),
})

/** The info hash in a path segment, lowercased. */
function parseHash (segment: string): Hash | undefined {
  try {
    const hash = decodeURIComponent(segment)
    if (/^[0-9a-fA-F]{40}$/.test(hash)) return hash.toLowerCase()
  } catch {
    // A malformed escape is no hash either.
  }
}

export function createServer (api: Api, { searchWaitMs = SEARCH_WAIT_MS }: { searchWaitMs?: number } = {}): http.Server {
  let searching = 0
  const waiting: Array<() => void> = []

  /** Takes one of the search slots; false after waiting too long or when the client has gone. */
  function slot (res: http.ServerResponse): Promise<boolean> {
    if (searching < CONCURRENT_SEARCHES) {
      searching++
      return Promise.resolve(true)
    }
    return new Promise(resolve => {
      const done = (taken: boolean) => {
        clearTimeout(timer)
        res.off('close', leave)
        resolve(taken)
      }
      const take = () => done(true)
      const leave = () => {
        waiting.splice(waiting.indexOf(take), 1)
        done(false)
      }
      const timer = setTimeout(leave, searchWaitMs)
      res.on('close', leave)
      waiting.push(take)
    })
  }

  async function search (res: http.ServerResponse, query: SearchQuery): Promise<SearchPage> {
    if (!await slot(res)) throw new Busy()
    try {
      return await api.search(query)
    } finally {
      // Hand the slot straight to the next in line.
      const next = waiting.shift()
      if (next) next()
      else searching--
    }
  }

  async function torznab (res: http.ServerResponse, params: Map<string, string>): Promise<Reply> {
    const t = param(params, 't')
    if (!t) return xml(error(200, 'Missing parameter (t)'))
    const fn = t.replace(/[A-Z]/g, c => c.toLowerCase())
    if (fn === 'caps') return xml(caps())
    const implied = FUNCTIONS.get(fn)
    if (!implied) return xml(error(202, 'No such function'))
    const query = torznabQuery(params, fn, implied)
    const items = query ? (await search(res, query)).items : []
    return { type: 'application/rss+xml; charset=utf-8', body: feed(items), returned: items }
  }

  async function rest (res: http.ServerResponse, path: string, params: Map<string, string>): Promise<Reply> {
    if (path === '/api/status') return json(await api.status())
    if (path === '/api/torrents') {
      const query = restQuery(params)
      if (typeof query === 'string') return failed(query, 400)
      const page = query ? await search(res, query) : { items: [], hasMore: false }
      return { ...json({ items: page.items.map(itemJson), hasMore: page.hasMore }), returned: page.items }
    }
    const segment = /^\/api\/torrents\/([^/]+)$/.exec(path)?.[1]
    if (segment === undefined) return failed('Not found', 404)
    const hash = parseHash(segment)
    if (!hash) return failed('The info hash is 40 hexadecimal characters', 400)
    const torrent = await api.get(hash)
    if (!torrent) return failed('No such torrent', 404)
    return { ...json(itemJson(torrent)), returned: [torrent] }
  }

  function send (res: http.ServerResponse, { status = 200, type, body }: Reply): void {
    if (res.destroyed) return
    res.statusCode = status
    res.setHeader('Content-Type', type)
    res.setHeader('Content-Length', Buffer.byteLength(body))
    if (status === 503) res.setHeader('Retry-After', '5')
    res.end(body)
  }

  async function handle (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Split by hand: new URL() would resolve dot segments and throws on some targets.
    const url = req.url ?? '/'
    const mark = url.indexOf('?')
    const path = mark < 0 ? url : url.slice(0, mark)
    res.setHeader('Cache-Control', 'no-store')
    if (path.startsWith('/api/')) res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0 }).end()
      return
    }
    // A later duplicate of a parameter wins.
    const params = new Map(new URLSearchParams(mark < 0 ? '' : url.slice(mark)))
    let reply: Reply
    try {
      switch (path) {
        case '/torznab/api':
          reply = await torznab(res, params)
          break
        case '/health':
          reply = { type: 'text/plain; charset=utf-8', body: 'ok' }
          break
        default:
          reply = await rest(res, path, params)
      }
      send(res, reply)
    } catch (cause) {
      const busy = cause instanceof Busy
      // The client is told nothing about the failure itself.
      if (!busy) console.error('index error:', cause)
      const status = busy ? 503 : 500
      const message = busy ? 'Too many searches, try again' : 'Internal error'
      send(res, path === '/torznab/api' ? xml(error(900, message), status) : failed(message, status))
      return
    }
    const old = now() - STALE_AFTER
    const hashes = reply.returned?.filter(t => t.checked < old).map(t => t.hash)
    if (hashes?.length) api.refresh(hashes)
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((cause: unknown) => {
      console.error('request failed:', cause)
    })
  })
}
