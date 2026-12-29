import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { calledTitle, matchTitle, readImdb, statedId, titleKeys } from './index.ts'
import type { KnownTitle } from './index.ts'

const TITLES: Array<Omit<KnownTitle, 'kind'> & { title: string, original?: string, aliases?: string[] }> = [
  { id: 1, type: 'movie', title: 'The Matrix', aliases: ['Матрица', 'La matrice'], year: 1999, runtime: 136, votes: 2_300_000 },
  { id: 2, type: 'tv_show', title: 'Lost', year: 2004, runtime: 44, votes: 600_000 },
  { id: 3, type: 'tv_show', title: 'Lost Girl', year: 2010, runtime: 44, votes: 40_000 },
  { id: 4, type: 'movie', title: 'The Jungle Book', year: 1967, runtime: 78, votes: 200_000 },
  { id: 5, type: 'movie', title: 'The Jungle Book', year: 2016, runtime: 106, votes: 300_000 },
  { id: 6, type: 'movie', title: 'Amélie', original: 'Le fabuleux destin d\'Amélie Poulain', year: 2001, runtime: 122, votes: 800_000 },
  { id: 7, type: 'tv_show', title: 'Taskmaster', year: 2015, runtime: 45, votes: 33_000 },
]
const keys = new Map<string, KnownTitle[]>()
for (const { title, original, aliases, ...known } of TITLES) {
  for (const { key, kind } of titleKeys(title, original ?? null, aliases)) keys.set(key, [...keys.get(key) ?? [], { ...known, kind }])
}
const match = (name: string, size = 8e9): number | null => matchTitle(name, size, key => keys.get(key) ?? [])

test('release names', () => {
  for (const [name, id] of [
    ['The.Matrix.1999.1080p.BluRay.x264-GROUP', 1],
    ['Матрица (1999) BDRip 1080p', 1],
    ['Lost.S03E14.720p.HDTV.x264', 2],
    ['Lost.Girl.S01E02.720p.HDTV.x264', 3],
    ['The.Jungle.Book.1967.1080p.BluRay.x264', 4],
    ['The Jungle Book (2016) [1080p] [YTS.AG]', 5],
    ['Amelie.2001.1080p.BluRay.x264', 6],
    ['Taskmaster S22E10 1080p AMZN WEB-DL', 7],
    ['Some.Other.Film.2012.1080p.BluRay.x264', null],
    ['', null],
  ] as const) assert.equal(match(name), id, name)
})

test('common words that are many titles do not hide the right one', () => {
  const crowd = Array.from({ length: 200 }, (_, i): KnownTitle => ({ id: 100 + i, type: 'movie', year: 1950 + i % 70, runtime: 90, votes: 100, kind: 0 }))
  const found = matchTitle('The.Matrix.1999.1080p.BluRay.x264-GROUP', 8e9, key => key === 'the' || key === 'matrix' ? [...keys.get(key) ?? [], ...crowd] : keys.get(key) ?? [])
  assert.equal(found, 1)
})

test('keys ignore case, accents, punctuation and a leading article', () => {
  assert.deepEqual(titleKeys('The Matrix', 'The Matrix', ['Mátrix']).map(k => k.key), ['thematrix', 'matrix'])
  assert.deepEqual(titleKeys('Fast & Furious', null).map(k => k.key), ['fastandfurious'])
  assert.deepEqual(titleKeys('…', null), [])
})

test('what a name states', () => {
  assert.equal(statedId('Martin (1977) {imdb-tt0077914}'), 'tt0077914')
  assert.equal(statedId('the_coldest_winter_in_peking_TT0082189'), 'tt0082189')
  assert.equal(statedId('tt123 butt0077914 tt007791400'), null)
  assert.equal(calledTitle('The.Matrix.1999.1080p'), 'thematrix')
  assert.equal(calledTitle('The Matrix'), null)
})

/** A compressed file in chunks that split lines and characters. */
async function * file (rows: string[][]): AsyncGenerator<Uint8Array> {
  const bytes = gzipSync(rows.map(row => row.join('\t') + '\n').join(''))
  for (let i = 0; i < bytes.length; i += 7) yield await Promise.resolve(bytes.subarray(i, i + 7))
}
const HEADERS = {
  basics: ['tconst', 'titleType', 'primaryTitle', 'originalTitle', 'isAdult', 'startYear', 'endYear', 'runtimeMinutes', 'genres'],
  ratings: ['tconst', 'averageRating', 'numVotes'],
  akas: ['titleId', 'ordering', 'title', 'region', 'language', 'types', 'attributes', 'isOriginalTitle'],
}
const basic = (id: string, type: string, title: string, year: string, adult = '0'): string[] => [id, type, title, title, adult, year, '\\N', '90', 'Drama,Sci-Fi']
const aka = (id: string, title: string): string[] => [id, '1', title, 'LV', '\\N', '\\N', '\\N', '0']

test('reads IMDb\'s files side by side', async () => {
  const titles = readImdb({
    basics: file([HEADERS.basics,
      basic('tt0000001', 'movie', 'Unrated', '2000'),
      basic('tt0000002', 'movie', 'Known', '2000'),
      basic('tt0000003', 'tvEpisode', 'Pilot', '2000'),
      basic('tt0000004', 'movie', 'Adult', '2000', '1'),
      basic('tt0000005', 'short', 'Little known', '2000'),
      // Ids are in the order of their text.
      basic('tt10000000', 'tvSeries', 'New', '2025'),
      basic('tt9999999', 'movie', 'No other names', '\\N')]),
    ratings: file([HEADERS.ratings, ['tt0000002', '7.5', '25'], ['tt0000003', '9', '900'], ['tt0000004', '5', '900'], ['tt0000005', '6', '99'], ['tt10000000', '8', '10'], ['tt9999999', '6.1', '1000']]),
    akas: file([HEADERS.akas, aka('tt0000001', 'x'), aka('tt0000002', 'Known'), aka('tt0000002', 'Zināmais'), aka('tt0000002', 'Zināmais'), aka('tt0000003', 'y'), aka('tt10000000', 'Jaunais')]),
  }, 2026)
  const found = []
  for await (const title of titles) found.push(title)
  assert.deepEqual(found, [
    { imdb: 'tt0000002', type: 'movie', title: 'Known', original: 'Known', aliases: ['Zināmais'], year: 2000, runtime: 90, rating: 7.5, votes: 25, genres: ['Drama', 'Sci-Fi'] },
    { imdb: 'tt10000000', type: 'tv_show', title: 'New', original: 'New', aliases: ['Jaunais'], year: 2025, runtime: 90, rating: 8, votes: 10, genres: ['Drama', 'Sci-Fi'] },
    { imdb: 'tt9999999', type: 'movie', title: 'No other names', original: 'No other names', aliases: [], year: null, runtime: 90, rating: 6.1, votes: 1000, genres: ['Drama', 'Sci-Fi'] },
  ])
})

test('a file that is cut off or not compressed fails', async () => {
  const whole = (): AsyncIterable<Uint8Array> => file([HEADERS.ratings])
  const cut = async function * (): AsyncGenerator<Uint8Array> { yield await Promise.resolve(gzipSync('a\tb\n'.repeat(1000)).subarray(0, 30)) }
  const plain = async function * (): AsyncGenerator<Uint8Array> { yield await Promise.resolve(Buffer.from('<html>')) }
  for (const basics of [cut, plain]) {
    await assert.rejects(async () => { for await (const title of readImdb({ basics: basics(), ratings: whole(), akas: whole() }, 2026)) assert.fail(title.title) })
  }
})
