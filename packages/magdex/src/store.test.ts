import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Store, migrate } from './store.ts'
import type { SearchQuery, Torrent } from './types.ts'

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
  store.insert([torrent(1, 'film')])
  const db = new DatabaseSync(file)
  const version = (): unknown => db.prepare('PRAGMA user_version').get()!.user_version
  const steps = ['ALTER TABLE torrents ADD COLUMN one INTEGER', 'ALTER TABLE torrents ADD COLUMN two INTEGER NOT NULL DEFAULT 7']
  const start = Number(version())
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
