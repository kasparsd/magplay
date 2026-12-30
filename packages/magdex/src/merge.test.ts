import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mergeIndex } from './index.ts'
import { Store } from './store.ts'
import type { NewTorrent, SearchQuery, Swarm } from './types.ts'

let dir: string
let dataDir: string
let target: string
let source: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magdex-merge-'))
  dataDir = path.join(dir, 'data')
  target = path.join(dataDir, 'index.db')
  source = path.join(dir, 'source.db')
  fill(target, [])
})

afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const hash = (n: number): string => n.toString(16).padStart(8, '0').padEnd(40, '0')
const torrent = (n: number, name: string, rest: Partial<NewTorrent> = {}): NewTorrent =>
  ({ hash: hash(n), name, size: 1, files: 1, category: 2000, swarm: null, added: n, checked: 0, contents: null, hashV2: null, ...rest })
const swarm = (seeders: number, leechers = 0): Swarm => ({ seeders, leechers })
const contents = { videos: 1, largestVideo: 5, subtitles: true, programs: false }

function using<T> (file: string, run: (store: Store) => T): T {
  mkdirSync(path.dirname(file), { recursive: true })
  const store = new Store(file, 16)
  try {
    return run(store)
  } finally {
    store.close()
  }
}
const fill = (file: string, torrents: NewTorrent[]): void => { using(file, store => store.insert(torrents)) }
const merge = async (from = source) => await mergeIndex({ dataDir }, from)
const find = (store: Store, text: string, rest: Partial<SearchQuery> = {}): number[] =>
  store.search({ text, categories: [], sort: 'seeders', limit: 100, offset: 0, ...rest }).items.map(t => parseInt(t.hash.slice(0, 8), 16))
const none = { added: 0, counted: 0, filesAdded: 0 }

test('torrents only the source has are found every way', async () => {
  fill(target, [torrent(1, 'Known film', { swarm: swarm(3) })])
  const album = torrent(2, 'Zoë Best of \u{E00C}', { category: 3000, swarm: swarm(900, 4), checked: 77, hashV2: hash(2).padEnd(64, 'a'), contents, paths: ['Disc 1/01 Crème Brûlée.flac', 'Disc 1/BigBuckBunny.flac', 'Disc 2/S1E2 фильм.mkv'] })
  fill(source, [album, torrent(3, 'Other film', { category: 2040 })])
  const progress: number[][] = []
  assert.deepEqual(await mergeIndex({ dataDir }, source, (...p) => progress.push(p)), { ...none, read: 2, added: 2 })
  assert.deepEqual(progress, [[0, 2], [2, 2]])
  using(target, store => {
    assert.equal(store.count(), 3)
    const { paths: _, ...kept } = album
    assert.deepEqual(store.get(hash(2)), { ...kept, name: 'Zoë Best of ' })
    for (const text of ['zoe best', 'zoe creme brulee', 'zoe big buck bunny', 'фильм 1x02', 'disc bigbuckbunny']) assert.deepEqual(find(store, text), [2], text)
    // Words of two files, and what only the source's category characters could match.
    assert.deepEqual(find(store, 'creme bunny'), [])
    assert.deepEqual(find(store, 'creme', { categories: [3000] }), [2])
    assert.deepEqual(find(store, 'creme', { categories: [2000] }), [])
    assert.deepEqual(find(store, '', { categories: [2040] }), [3])
    assert.deepEqual(find(store, 'film'), [1, 3])
    assert.deepEqual(find(store, ''), [2, 1, 3])
    assert.deepEqual(find(store, '', { sort: 'added' }), [3, 2, 1])
  })
})

test('the count that is newer wins, and any count beats none', async () => {
  // Seeders and time of the target's count, of the source's, and whether the source's is taken.
  const cases: Array<[number | null, number, number | null, number, boolean]> = [
    [5, 100, 900, 200, true],
    [5, 200, 900, 100, false],
    [5, 100, 900, 100, false],
    [5, 0, 900, 0, false],
    [5, 0, 900, 100, true],
    [5, 100, 900, 0, false],
    [5, 100, 0, 200, true],
    [5, 100, null, 200, false],
    [null, 200, 900, 100, true],
    [null, 0, 900, 0, true],
    [null, 100, null, 200, false],
  ]
  const side = (at: 0 | 2) => cases.map((c, i) => torrent(i + 1, `film ${i}`, { swarm: c[at] === null ? null : swarm(c[at], at), checked: c[at + 1] as number }))
  // The other order, so that ids of the two don't match.
  fill(target, side(0))
  fill(source, side(2).reverse())
  assert.deepEqual(await merge(), { ...none, read: cases.length, counted: cases.filter(c => c[4]).length })
  using(target, store => {
    cases.forEach(([before, , after, , taken], i) => {
      const seeders = taken ? after : before
      const { swarm: count, checked } = store.get(hash(i + 1))!
      assert.deepEqual([count, checked], [seeders === null ? null : swarm(seeders, taken ? 2 : 0), cases[i]![taken ? 3 : 1]], `case ${i}`)
    })
    // The tier tokens decide the order once there are many matches.
    store.insert(Array.from({ length: 600 }, (_, i) => torrent(i + 100, 'film', { swarm: swarm(2) })))
    assert.deepEqual(find(store, 'film', { limit: 4 }), [10, 9, 5, 1])
  })
  assert.deepEqual(await merge(), { ...none, read: cases.length })
})

test('a file list is filled in when there is none', async () => {
  fill(target, [torrent(1, 'one'), torrent(2, 'two', { category: 5040 }), torrent(3, 'three', { contents, paths: ['delta.mkv'] }), torrent(4, 'four', { contents }), torrent(5, 'five')])
  fill(source, [
    torrent(5, 'five'),
    torrent(4, 'four', { contents, paths: ['epsilon.mkv'] }),
    torrent(3, 'three', { contents, paths: ['gamma.mkv'] }),
    torrent(2, 'two', { contents, paths: ['alpha.mkv', 'beta.mkv'] }),
    torrent(1, 'one', { contents }),
  ])
  assert.deepEqual(await merge(), { ...none, read: 5, filesAdded: 2 })
  using(target, store => {
    assert.deepEqual(['alpha', 'two beta', 'gamma', 'delta', 'epsilon'].map(word => find(store, word)), [[2], [2], [], [3], []])
    // In the target's category, not the source's.
    assert.deepEqual([find(store, 'alpha', { categories: [5040] }), find(store, 'alpha', { categories: [2000] })], [[2], []])
    assert.deepEqual([1, 2, 5].map(n => store.get(hash(n))!.contents), [contents, contents, null])
  })
  assert.deepEqual(await merge(), { ...none, read: 5 })
})

test('merging twice adds nothing, and the most files a torrent has are kept', async () => {
  const paths = Array.from({ length: 128 }, (_, i) => `part word${i}x.mkv`)
  fill(source, [torrent(1, 'pack', { contents, paths }), torrent(2, 'next', { contents, paths: ['tail.mkv'] })])
  assert.deepEqual(await merge(), { ...none, read: 2, added: 2 })
  assert.deepEqual(await merge(), { ...none, read: 2 })
  using(target, store => {
    assert.equal(store.count(), 2)
    assert.deepEqual(['word0x', 'word127x', 'tail'].map(word => find(store, word)), [[1], [1], [2]])
  })
})

test('more than one batch, by torrents and by files', async () => {
  const paths = Array.from({ length: 100 }, (_, i) => `song number${i}x.mp3`)
  fill(source, Array.from({ length: 5600 }, (_, i) => torrent(i + 1, `name${i + 1}x`, i < 600 ? { contents, paths } : {})))
  const read: number[] = []
  assert.deepEqual(await mergeIndex({ dataDir }, source, n => read.push(n)), { ...none, read: 5600, added: 5600 })
  assert.deepEqual(read, [0, 500, 5500, 5600])
  using(target, store => {
    assert.deepEqual(find(store, 'name600x number99x'), [600])
    assert.deepEqual(find(store, 'name5600x'), [5600])
  })
})

test('titles are those of the target', async () => {
  const film = (name: string) => ({ imdb: 'tt0000001', type: 'movie' as const, title: name, original: name, aliases: [], year: 1999, runtime: 100, rating: 7, votes: 100_000, genres: ['Drama'] })
  using(target, store => {
    store.addTitles([film('First Film')])
    store.insert([torrent(1, 'First.Film.1999.720p.x264', { swarm: swarm(3), checked: 1 })])
  })
  using(source, store => {
    store.addTitles([film('Second Film')])
    store.insert([torrent(1, 'First.Film.1999.720p.x264', { swarm: swarm(40), checked: 2 }), torrent(2, 'First.Film.1999.1080p.x264', { swarm: swarm(9) }), torrent(3, 'Second.Film.1999.1080p.x264')])
  })
  assert.deepEqual(await merge(), { read: 3, added: 2, counted: 1, filesAdded: 0 })
  using(target, store => {
    const { title, releases } = store.title('tt0000001', 10)!
    assert.deepEqual([title.title, title.seeders, title.releases, releases.map(t => t.hash)], ['First Film', 40, 2, [hash(1), hash(2)]])
  })
})

test('the source stays as it is, whatever its path', async () => {
  const odd = path.join(dir, 'a b?c#d%20é', 'my index.db')
  fill(odd, [torrent(1, 'film', { contents, paths: ['alpha.mkv'] })])
  const before = readFileSync(odd)
  assert.deepEqual(await merge(odd), { ...none, read: 1, added: 1 })
  assert.ok(before.equals(readFileSync(odd)))
  assert.deepEqual(readdirSync(path.dirname(odd)), ['my index.db'])
})

/** Copies an index that is open, with changes that are only in its WAL. */
function withWal (to: string): void {
  using(path.join(dir, 'live', 'index.db'), store => {
    store.insert([torrent(1, 'written')])
    const db = new DatabaseSync(path.join(dir, 'live', 'index.db'))
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    db.close()
    store.insert([torrent(2, 'pending', { contents, paths: ['alpha.mkv'] })])
    for (const end of ['', '-wal']) copyFileSync(path.join(dir, 'live', `index.db${end}`), `${to}${end}`)
  })
}

test('changes in the WAL are read, also through a link', async () => {
  withWal(source)
  const link = path.join(dir, 'elsewhere', 'link.db')
  mkdirSync(path.dirname(link))
  symlinkSync(source, link)
  const before = [source, `${source}-wal`].map(file => readFileSync(file))
  assert.deepEqual(await merge(link), { ...none, read: 2, added: 2 })
  assert.deepEqual([source, `${source}-wal`].map((file, i) => existsSync(file) && before[i]!.equals(readFileSync(file))), [true, true])
  using(target, store => assert.deepEqual(find(store, 'alpha'), [2]))
})

test('a source that is in use is read', async () => {
  const store = new Store(source, 16)
  try {
    store.insert([torrent(1, 'film')])
    assert.deepEqual(await merge(), { ...none, read: 1, added: 1 })
    assert.equal(store.insert([torrent(2, 'later')]), 1)
    assert.deepEqual(await merge(), { ...none, read: 2, added: 1 })
  } finally {
    store.close()
  }
})

test('a source that cannot be written', { skip: process.getuid?.() === 0 }, async () => {
  const folder = path.join(dir, 'fixed')
  const file = path.join(folder, 'index.db')
  fill(file, [torrent(1, 'film')])
  chmodSync(folder, 0o555)
  try {
    assert.deepEqual(await merge(file), { ...none, read: 1, added: 1 })
    chmodSync(folder, 0o755)
    withWal(file)
    chmodSync(folder, 0o555)
    await assert.rejects(merge(file), /cannot read .*index\.db with the changes in its -wal file, which takes a folder that can be written/)
  } finally {
    chmodSync(folder, 0o755)
  }
})

test('refuses what is no other index, and creates nothing', async () => {
  rmSync(dataDir, { recursive: true })
  const at = (name: string, sql?: string): string => {
    const file = path.join(dir, name)
    if (sql === undefined) return file
    fill(file, [torrent(1, 'film')])
    const db = new DatabaseSync(file)
    db.exec(sql)
    db.close()
    return file
  }
  writeFileSync(at('text'), 'not a database, and longer than its header would be '.repeat(20))
  writeFileSync(at('empty'), '')
  const plain = new DatabaseSync(at('plain'))
  plain.exec('CREATE TABLE torrents (id INTEGER PRIMARY KEY)')
  plain.close()
  for (const [file, message] of [
    [at('missing'), /missing does not exist/],
    [dir, /is not a file/],
    [at('text'), /text is not an index of magdex/],
    [at('empty'), /empty is not an index of magdex/],
    [at('plain'), /plain is not an index of magdex/],
    [at('old', 'PRAGMA user_version = 2'), /older version of magdex \(schema 2, this one needs \d+\); open it once/],
    [at('new', 'PRAGMA user_version = 99'), /newer version of magdex \(schema 99/],
  ] as const) {
    await assert.rejects(merge(file), message)
    assert.equal(existsSync(dataDir), false)
  }

  fill(source, [torrent(1, 'film')])
  await assert.rejects(merge(), /there is no index to merge into at .*index\.db/)
  assert.equal(existsSync(dataDir), false)

  fill(target, [torrent(1, 'film')])
  symlinkSync(target, at('symlink'))
  linkSync(target, at('hardlink'))
  for (const file of [target, at('symlink'), at('hardlink'), path.join(dataDir, '..', 'data', 'index.db')]) await assert.rejects(merge(file), /is the index to merge into/)
})
