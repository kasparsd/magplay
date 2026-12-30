import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Store, migrate } from './store.ts'
import type { ImdbTitle } from 'title-matcher'
import type { BrowseQuery, SearchQuery, Torrent } from './types.ts'

let dir: string
let file: string
let store: Store

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magdex-store-'))
  file = path.join(dir, 'db')
  store = new Store(file, 16)
})

afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const hash = (n: number): string => n.toString(16).padStart(8, '0').padEnd(40, '0')
const torrent = (n: number, name: string, category = 2000, seeders: number | null = null): Torrent => ({
  hash: hash(n),
  name,
  size: 1,
  files: 1,
  category,
  swarm: seeders === null ? null : { seeders, leechers: 1 },
  added: n,
  checked: 0,
  contents: null,
  hashV2: null,
})
const query = (text: string, rest: Partial<SearchQuery> = {}): SearchQuery =>
  ({ text, categories: [], sort: 'seeders', limit: 100, offset: 0, ...rest })
const numbers = (items: Torrent[]): number[] => items.map(t => parseInt(t.hash.slice(0, 8), 16))
const found = (text: string, rest?: Partial<SearchQuery>): number[] => numbers(store.search(query(text, rest)).items)
const range = (length: number): number[] => Array.from({ length }, (_, i) => i + 1)

function allPages (q: SearchQuery): number[] {
  const out: number[] = []
  for (let offset = 0; ; offset += q.limit) {
    const page = store.search({ ...q, offset })
    out.push(...numbers(page.items))
    if (!page.hasMore) return out
    assert.equal(page.items.length, q.limit)
  }
}

test('hostile queries', () => {
  store.insert([torrent(1, 'Ubuntu AND OR NOT NEAR text \u{E00C}\u{F0001} x', 4000, 1)])
  for (const text of ['"', '"""', '*', '(', ')))((', '!!! ... ---', '😀🎬', '\u{E000} \u{E100}', '^:+-{}', '\0', '\uD800']) {
    assert.deepEqual(found(text), [], JSON.stringify(text))
  }
  for (const text of ['AND', 'or', 'NOT ubuntu', 'NEAR(ubuntu text)', 'ubuntu*', '"ubuntu', 'text:ubuntu', 'ubuntu\0x']) {
    store.search(query(text))
  }
  assert.deepEqual(found('near (ubuntu* "or")'), [1])
  assert.deepEqual(found('ubuntu\u{E00C}text'), [1])
  assert.deepEqual(found(''), [1])
  assert.deepEqual(found('  \u0085'), [1])
  // Private-use characters in a name cannot fake a tier.
  assert.equal(store.get(hash(1))?.name, 'Ubuntu AND OR NOT NEAR text  x')
  assert.deepEqual(found('ubuntu '.repeat(10_000)), [1])
  store.search(query('ubuntu', { categories: range(5000) }))
  for (const bad of [NaN, -1, 1e12, Infinity]) store.search(query('ubuntu', { categories: [bad], limit: bad, offset: bad }))
})

// No character may make a query word turn into a phrase or otherwise break the FTS5 syntax.
test('every character', () => {
  // In memory, as file locks would be most of the time.
  const memory = new Store(':memory:', 16)
  let text = ''
  let chars = 0
  for (let code = 0; code <= 0x10FFFF; code++) {
    const c = String.fromCodePoint(code)
    // Unassigned and private-use characters are alike, so a sample of them does.
    if (/[\p{Cn}\p{Co}]/u.test(c) && code % 97) continue
    text += `a${c}b ${c}${c} `
    // Ten characters give at most the number of words a search uses.
    if (++chars % 10 === 0 || code === 0x10FFFF) {
      assert.doesNotThrow(() => memory.search(query(text)), `up to U+${code.toString(16)}`)
      text = ''
    }
  }
  memory.close()
})

test('diacritics and words', () => {
  store.insert([torrent(1, 'Amélie.2001'), torrent(2, "Zoë's Crème-Brûlée S01E02"), torrent(3, 'Ærø фильм')])
  assert.deepEqual(found('amelie 2001'), [1])
  assert.deepEqual(found('AMÉLIE'), [1])
  assert.deepEqual(found('creme brulee s01e02 zoe'), [2])
  assert.deepEqual(found('s01'), [2])
  assert.deepEqual(found('creme 1x02'), [2])
  assert.deepEqual(found('ФИЛЬМ'), [3])
})

test('exact ordering and added', () => {
  const seeders = [5, 900, null, 7, 5, 0]
  assert.equal(store.insert(seeders.map((s, i) => torrent(i + 1, 'film', 2000, s))), 6)
  assert.deepEqual(found('film'), [2, 4, 5, 1, 6, 3])
  assert.deepEqual(found(''), [2, 4, 5, 1, 6, 3])
  assert.deepEqual(found('film', { sort: 'added' }), [6, 5, 4, 3, 2, 1])
  const last = store.search(query('', { sort: 'added', limit: 2, offset: 4 }))
  assert.deepEqual([numbers(last.items), last.hasMore], [[2, 1], false])
  const middle = store.search(query('film', { limit: 2, offset: 2 }))
  assert.deepEqual([numbers(middle.items), middle.hasMore], [[5, 1], true])
})

test('tiered paging has no gaps or repeats', () => {
  const total = 1200
  const seeders = (n: number): number | null => n % 13 ? (n * 7919) % 3000 : null
  const tier = (n: number): number => Math.min((seeders(n) ?? 0) === 0 ? 0 : (seeders(n) ?? 0).toString(2).length, 12)
  store.insert(range(total).map(n => torrent(n, 'film', 5040, seeders(n))))

  // Newest first within a tier decides which page a row is on; seeders order the page.
  const order = range(total).sort((a, b) => tier(b) - tier(a) || b - a)
  const expected: number[] = []
  for (let i = 0; i < total; i += 77) {
    expected.push(...order.slice(i, i + 77).sort((a, b) => (seeders(b) ?? 0) - (seeders(a) ?? 0) || tier(b) - tier(a) || b - a))
  }
  for (const text of ['film', '']) assert.deepEqual(allPages(query(text, { limit: 77 })), expected)
  assert.deepEqual(allPages(query('film', { sort: 'added' })), range(total).reverse())
})

test('offset is clamped', () => {
  store.insert(range(10_300).map(n => torrent(n, 'film')))
  for (const sort of ['seeders', 'added'] as const) {
    assert.equal(store.search(query('film', { sort, offset: 9900 })).hasMore, true)
    const last = store.search(query('film', { sort, offset: 50_000 }))
    assert.deepEqual([numbers(last.items)[0], last.items.length, last.hasMore], [300, 100, false])
  }
  assert.equal(found('film', { limit: 0 }).length, 1)
})

test('categories', () => {
  store.insert([5000, 5040, 5030, 2040, 3030, 8000].map((c, i) => torrent(i + 1, 'x', c)))
  assert.deepEqual(found('x', { categories: [5000] }), [3, 2, 1])
  assert.deepEqual(found('', { categories: [5040] }), [2])
  assert.deepEqual(found('x', { categories: [5040, 2000] }), [4, 2])
  assert.deepEqual(found('', { categories: [3030] }), [5])
  assert.deepEqual(found('x', { categories: [7000] }), [])
  assert.deepEqual(found('y', { categories: [5000] }), [])
})

test('the torrent to count again has no seeders, or the oldest count', () => {
  const at = (n: number, seeders: number | null, checked: number) => ({ ...torrent(n, `film ${n}`), swarm: seeders === null ? null : { seeders, leechers: 0 }, checked })
  store.insert([at(1, 9, 50), at(2, 9, 0), at(3, 0, 60), at(4, null, 40), at(5, 0, 200)])
  const pick = (...ns: number[]) => store.stalest(ns.map(hash), 100)
  assert.deepEqual(pick(1, 2, 3, 4, 5), { hash: hash(4), seeders: null })
  assert.deepEqual(pick(1, 2, 3, 5), { hash: hash(3), seeders: 0 })
  assert.deepEqual(pick(1, 2), { hash: hash(2), seeders: 9 })
  assert.equal(pick(5, 999), null, 'counted lately, or unknown')
})

test('peers without a count keep the seeders there were', () => {
  store.insert([torrent(1, 'film'), { ...torrent(2, 'film'), swarm: null }])
  store.updateCounts([{ hash: hash(1), swarm: { seeders: 7, leechers: 3 } }])
  store.updateCounts([1, 2].map(n => ({ hash: hash(n), swarm: { seeders: null, leechers: 5 } })))
  assert.deepEqual(store.get(hash(1))?.swarm, { seeders: 7, leechers: 5 })
  assert.equal(store.get(hash(2))?.swarm, null)
  assert.ok(store.get(hash(2))!.checked > 0)
})

test('count updates move tiers', () => {
  // More than the cap, so the order comes from the tier tokens.
  store.insert(range(510).map(n => torrent(n, 'film', 5040)))
  const top = (): number[] => found('film', { limit: 2, categories: [5040] })
  const update = (seeders: number, leechers = 0): void => store.updateCounts([{ hash: hash(1), swarm: { seeders, leechers } }])
  assert.deepEqual(top(), [510, 509])

  store.updateCounts([1, 999_999].map(n => ({ hash: hash(n), swarm: { seeders: 100, leechers: 3 } })))
  assert.deepEqual(top(), [1, 510])
  assert.deepEqual(store.get(hash(1))?.swarm, { seeders: 100, leechers: 3 })
  assert.ok(store.get(hash(1))!.checked > 0)

  // Same tier, then back down.
  update(101)
  assert.deepEqual(top(), [1, 510])
  update(0)
  assert.deepEqual(top(), [510, 509])
  store.optimize()
  assert.equal(found('film').length, 100)
})

test('duplicates, unknown, count and reopening', () => {
  const a = torrent(1, 'one', 2000, 1)
  assert.equal(store.insert([a, a]), 1)
  assert.equal(store.insert([torrent(1, 'other'), torrent(2, 'two')]), 1)
  assert.equal(store.count(), 2)
  assert.deepEqual(store.get(hash(1)), a)
  assert.equal(store.get(hash(3)), null)
  assert.deepEqual(store.unknown([hash(1), hash(3), hash(2)]), [hash(3)])
  assert.deepEqual(found('other'), [])
  const again = new Store(file, 16)
  assert.equal(again.count(), 2)
  again.close()
})

// Deleting from the full-text index can leave a last insert rowid beyond 2^53, which node:sqlite refuses to read.
test('many counts moving tiers in one batch, then more writes', () => {
  store.insert(range(50).map(n => torrent(n, 'film')))
  for (const seeders of [9, 99]) {
    store.updateCounts(range(50).map(n => ({ hash: hash(n), swarm: { seeders: seeders + n, leechers: 0 } })))
  }
  assert.equal(store.insert([torrent(1, 'film'), torrent(51, 'film')]), 1)
  assert.equal(found('film', { limit: 1 })[0], 50)
})

test('a failed batch is rolled back', () => {
  const broken = { ...torrent(2, ''), name: null as unknown as string }
  assert.throws(() => store.insert([torrent(1, 'film'), broken]), TypeError)
  assert.equal(store.count(), 0)
  assert.equal(store.get(hash(1)), null)
  assert.equal(store.insert([torrent(1, 'film')]), 1)
})

test('oversized numbers are clamped, and can be read however they were stored', () => {
  store.insert([{ ...torrent(1, 'a\0b'), size: 2 ** 70, files: 2 ** 40 }])
  assert.deepEqual([store.get(hash(1))?.size, store.get(hash(1))?.files, store.get(hash(1))?.name], [Number.MAX_SAFE_INTEGER, 2 ** 32 - 1, 'a\0b'])
  const db = new DatabaseSync(file)
  db.exec('UPDATE torrents SET size = 9223372036854775807')
  db.close()
  assert.equal(store.get(hash(1))?.size, Number.MAX_SAFE_INTEGER)
})

test('versions that cannot be opened are refused', () => {
  for (const [version, message] of [[1, /too old to upgrade \(schema 1\)/], [99, /newer version of magdex \(schema 99/]] as const) {
    const other = path.join(dir, `v${version}`)
    const db = new DatabaseSync(other)
    db.exec(`PRAGMA user_version = ${version}`)
    db.close()
    assert.throws(() => new Store(other, 16), message)
  }
})

test('migrations run once each, and a failed one changes nothing', () => {
  const db = new DatabaseSync(':memory:')
  const version = (): unknown => db.prepare('PRAGMA user_version').get()!.user_version
  const steps = ['ALTER TABLE torrents ADD COLUMN one INTEGER', 'ALTER TABLE torrents ADD COLUMN two INTEGER NOT NULL DEFAULT 7']
  migrate(db, [])
  const start = Number(version())
  db.exec("INSERT INTO torrents (hash, size, files, category, added, checked, entries, name) VALUES (x'00', 1, 1, 2000, 1, 0, 0, 'film')")
  migrate(db, steps.slice(0, 1))
  assert.throws(() => migrate(db, [steps[0]!, steps[1]!, 'nonsense']), /syntax error/)
  assert.equal(version(), start + 1)
  migrate(db, steps)
  migrate(db, steps)
  assert.deepEqual([version(), { ...db.prepare('SELECT one, two FROM torrents').get() }], [start + 2, { one: null, two: 7 }])
  const fresh = new DatabaseSync(':memory:')
  migrate(fresh, steps)
  const columns = (d: DatabaseSync): unknown[] => d.prepare("SELECT name FROM pragma_table_info('torrents')").all().map(c => c.name)
  assert.deepEqual(columns(fresh), columns(db))
  fresh.close()
  db.close()
})

const withFiles = (n: number, name: string, paths: string[], category = 2000, seeders: number | null = null) => ({ ...torrent(n, name, category, seeders), paths })

test('files are found after names, all words in one file and the name', () => {
  store.insert([
    withFiles(1, 'The Beatles 1969', ['Come Together.flac', 'Something.flac'], 3000, 50),
    withFiles(2, 'Come Together Beatles', [], 3000, 1),
    withFiles(3, 'Mixed', ['Come.flac', 'Together.flac', 'Beatles.flac'], 3000, 99),
    withFiles(4, 'Best of', ['Beatles/01 Come Together.mp3', 'Beatles/02 Come Together (live).mp3'], 3000, 70),
    withFiles(5, 'Show pack', ['Show.S01E01.mkv', 'Show.S01E02.mkv'], 5040),
  ])
  assert.deepEqual(found('beatles come together'), [2, 4, 1])
  assert.deepEqual(found('beatles come together', { categories: [3000] }), [2, 4, 1])
  assert.deepEqual(found('beatles come together', { categories: [5000] }), [])
  assert.deepEqual(found('beatles come together', { sort: 'added' }), [4, 2, 1])
  assert.deepEqual(found('show 1x02'), [5])
  for (const sort of ['seeders', 'added'] as const) {
    assert.deepEqual(allPages(query('beatles come together', { sort, limit: 1 })), sort === 'seeders' ? [2, 4, 1] : [4, 2, 1])
  }
  // A new tier indexes the name again and leaves the files alone.
  store.updateCounts([{ hash: hash(1), swarm: { seeders: 5000, leechers: 0 } }])
  store.optimize()
  assert.deepEqual(found('beatles come together'), [2, 1, 4])
})

test('a search that many names match leaves the files out', () => {
  store.insert([withFiles(1, 'other', ['film.mkv']), ...range(600).map(n => torrent(n + 1, 'film'))])
  assert.ok(!allPages(query('film')).includes(1))
})

test('common words are ignored for files', () => {
  store.insert([withFiles(1, 'pack', ['Tears.of.Steel.mkv', 'other film.mkv']), torrent(2, 'the of')])
  assert.deepEqual(found('the tears of steel'), [1])
  for (const sort of ['seeders', 'added'] as const) assert.deepEqual(found('the of', { sort }), [2])
})

test('files of one torrent do not use up the limit', () => {
  const many = Array.from({ length: 100 }, (_, i) => `film part${i}.mkv`)
  store.insert(range(10).map(n => withFiles(n, `pack ${n}`, many)))
  assert.deepEqual(found('film'), range(10).reverse())
  assert.deepEqual(found('film', { sort: 'added', limit: 3, offset: 2 }), [8, 7, 6])
})

test('importing files', () => {
  store.insert([torrent(1, 'one'), torrent(2, 'two'), { ...torrent(3, 'three'), contents: { videos: 1, largestVideo: 5, subtitles: false, programs: false } }, torrent(4, 'four')])
  const files = (...paths: string[]) => paths.map((path, size) => ({ path, size }))
  const add = store.fileImport(name => name === 'four')
  assert.equal(add(new Map([[hash(2), files('alpha.mkv', 'x.srt')], [hash(1), files('beta.mkv', 'gamma.mkv')], [hash(3), files('delta.mkv', 'e.txt')], [hash(4), files('evil.mkv', 'e.txt')], [hash(9), files('a.mkv', 'b.mkv')]])), 2)
  // The rest of a torrent's files, in later batches.
  assert.equal(add(new Map([[hash(1), files('single.mkv')]])), 0)
  assert.equal(add(new Map([[hash(2), files('run.exe', 'omega.mkv')]])), 0)
  assert.deepEqual(['alpha', 'omega', 'beta', 'gamma', 'single', 'delta', 'evil'].map(word => found(word)), [[2], [2], [1], [1], [1], [], []])
  assert.deepEqual(store.get(hash(2))?.contents, { videos: 2, largestVideo: 1, subtitles: true, programs: true })
  assert.equal(store.get(hash(4))?.contents, null)
  // Importing the same again changes nothing.
  assert.equal(store.fileImport(() => false)(new Map([[hash(2), files('new.mkv', 'b.mkv')]])), 0)
  assert.deepEqual(found('new'), [])
})

test('contents and a v2 hash are kept', () => {
  const t: Torrent = { ...torrent(1, 'x'), contents: { videos: 3, largestVideo: 2 ** 40, subtitles: false, programs: true }, hashV2: hash(1).padEnd(64, 'a') }
  store.insert([t])
  assert.deepEqual(store.get(hash(1)), t)
})

const title = (id: number, name: string, rest: Partial<ImdbTitle> = {}): ImdbTitle =>
  ({ imdb: `tt${String(id).padStart(7, '0')}`, type: 'movie', title: name, original: name, aliases: [], year: 1999, runtime: 100, rating: 7, votes: 100_000, genres: ['Drama'], ...rest })
const filter: BrowseQuery = { type: 'movie', genres: [], years: [], resolutions: [], sort: 'seeders', limit: 10, offset: 0 }
const browsed = (rest: Partial<BrowseQuery> = {}): string[] => store.browse({ ...filter, ...rest }).items.map(item => item.title.title)
const linkAll = (): void => { while (store.linkTitles(5)?.linked) { /* the next slice */ } }

test('new and old torrents get a title, and titles their releases', () => {
  store.insert([torrent(1, 'The.Matrix.1999.1080p.BluRay.x264', 2000, 5), torrent(2, 'Unrelated.Thing.2003.720p.x264', 2000, 9)])
  assert.equal(store.linkTitles(5), null)
  store.addTitles([title(133093, 'The Matrix', { genres: ['Action', 'Sci-Fi'], rating: 8.7 }), title(2, 'Dark City', { year: 1998 }), title(3, 'Lost', { type: 'tv_show', year: 2004 })])
  assert.equal(store.hasTitles(), false)
  store.titlesFetched(1000)
  assert.deepEqual(store.titleState(), { fetched: 1000, count: 3, linked: 0 })
  linkAll()
  assert.deepEqual(store.titleState(), { fetched: 1000, count: 3, linked: null })
  assert.equal(store.hasTitles(), true)

  store.insert([
    torrent(3, 'The.Matrix.1999.2160p.UHD.BluRay.x265', 2000, 20),
    torrent(4, 'Dark City (1998) [1080p]', 2000, 7),
    torrent(5, 'Lost.S01E02.720p.HDTV.x264', 5000, 50),
    torrent(6, 'The Matrix 1999 soundtrack 1080p', 3000, 90),
    torrent(7, 'renamed film {imdb-tt0000002}', 2000, 1),
  ])
  assert.deepEqual(browsed(), ['The Matrix', 'Dark City'])
  assert.deepEqual(browsed({ sort: 'added' }), ['Dark City', 'The Matrix'])
  assert.deepEqual(browsed({ type: 'tv_show' }), ['Lost'])
  assert.deepEqual(browsed({ limit: 1, offset: 1 }), ['Dark City'])
  assert.equal(store.browse({ ...filter, limit: 1 }).hasMore, true)
  assert.deepEqual(browsed({ genres: ['Sci-Fi', 'Western'] }), ['The Matrix'])
  assert.deepEqual(browsed({ genres: ['Western'] }), [])
  assert.deepEqual(browsed({ years: [1998, 2004] }), ['Dark City'])
  assert.deepEqual(browsed({ resolutions: ['2160p'] }), ['The Matrix'])
  assert.deepEqual(browsed({ resolutions: ['1p'] }), [])

  const matrix = store.title('tt0133093', 10)!
  assert.deepEqual(numbers(matrix.releases), [3, 1])
  assert.deepEqual(matrix.title, { imdb: 'tt0133093', type: 'movie', title: 'The Matrix', year: 1999, rating: 8.7, runtime: 100, genres: ['Action', 'Sci-Fi'], seeders: 20, releases: 2 })
  assert.equal(store.title('tt0000009', 10), null)
  assert.equal(store.title('nonsense', 10), null)
  assert.deepEqual(store.latest(2000, 2).map(x => [numbers([x.torrent])[0], x.title?.title]), [[7, 'Dark City'], [4, 'Dark City']])
})

test('counts leave out their own filter', () => {
  store.addTitles([title(1, 'First Film', { genres: ['Drama'] }), title(2, 'Second Film', { genres: ['Drama', 'War'], year: 2001 }), title(3, 'Never Shared')])
  store.insert([torrent(1, 'First.Film.1999.1080p.x264'), torrent(2, 'Second.Film.2001.720p.x264')])
  assert.deepEqual(store.titleCounts({ type: 'movie', genres: ['War'], years: [], resolutions: [] }), {
    genres: [{ genre: 'Drama', count: 2 }, { genre: 'War', count: 1 }],
    years: [{ year: 2001, count: 1 }],
    resolutions: [{ resolution: '720p', count: 1 }],
  })
})

test('seeders of a title follow its releases, and a refresh keeps them', () => {
  store.addTitles([title(1, 'First Film')])
  store.insert([torrent(1, 'First.Film.1999.1080p.x264', 2000, 30), torrent(2, 'First.Film.1999.720p.x264', 2000, 8)])
  const seeders = (): number => store.title('tt0000001', 1)!.title.seeders
  assert.equal(seeders(), 30)
  store.updateCounts([{ hash: hash(1), swarm: { seeders: 2, leechers: 0 } }])
  assert.equal(seeders(), 8)
  store.addTitles([title(1, 'First Film', { rating: 9 })])
  store.titlesFetched(5)
  linkAll()
  assert.deepEqual([store.title('tt0000001', 1)!.title.rating, seeders(), store.title('tt0000001', 1)!.title.releases], [9, 8, 2])
})
