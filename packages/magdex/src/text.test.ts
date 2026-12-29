import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_ENTRIES, canonical, contentsOf, fileTexts, fileWords, searchText, searchable } from './text.ts'

/** The words added to a text. */
const added = (text: string): string => searchText(text).slice(text.length).trim()

test('seasons and episodes in every spelling', () => {
  for (const [text, words] of [
    ['Show.S01E02.1080p', 's01 s01e02'],
    ['Show s1e2', 's01 s01e02'],
    ['Show S01 E02', 's01 s01e02'],
    ['Show 1x02', 's01 s01e02'],
    ['Show S01E01-E03', 's01 s01e01 s01e02 s01e03'],
    ['Show S01E01-03', 's01 s01e01 s01e02 s01e03'],
    ['Show S01E01E02', 's01 s01e01 s01e02'],
    ['Show S01E05-2019', 's01 s01e05'],
    ['Show S01-S03', 's01 s02 s03'],
    ['Show S01-03', 's01 s02 s03'],
    ['Show Season 2', 's02'],
    ['Show Seasons 1-3', 's01 s02 s03'],
    ['Сериал Сезон: 1', 's01'],
    ['Show S01 - 05', 's01'],
    ['Film 1920x1080 x264 2019', ''],
    ['Compass101 class1a', 'Compass 101 class 1a'],
  ] as const) assert.equal(added(text), words, text)
})

test('joined words', () => {
  assert.equal(added('BigBuckBunny_124'), 'Big Buck Bunny')
  assert.equal(added('DVDRip WEBRip x265 HBO2'), '')
})

test('query words', () => {
  assert.deepEqual(['1x02', 's1e2', 's01e02', '1920x1080', 's01', 'x'].map(canonical), ['s01e02', 's01e02', 's01e02', '1920x1080', 's01', 'x'])
})

test('only files that add words have an entry', () => {
  assert.deepEqual(fileTexts('Big Film 1080p', ['Big.Film.1080p.mkv', 'cd1/big film.avi', 'Other Film.mkv', '01.mkv']), ['cd1/big film Big Film 1080p', 'Other Film Big Film 1080p'])
  assert.deepEqual(fileTexts('Tales of x', ['The Theory of a Tale.mkv', 'x from a.mkv']).map(t => t.split(/\s+/).filter(Boolean)), [['Theory', 'Tale', 'Tales', 'x']])
  assert.deepEqual(fileWords(['the', 'tale', 'of', 's01e02']), ['tale', 's01e02'])
  assert.deepEqual(fileTexts('BigFilm.S01E02.mkv', ['BigFilm.S01E02.mkv']), [])
  assert.deepEqual(fileTexts('x', [`${'0123456789abcdef'.repeat(2)}.mkv`, `${'a'.repeat(50)}.mkv`]), [])
})

test('media files are searchable, the largest first', () => {
  const files = ['a.mkv', 'b.nfo', 'c.mp3', 'Sample/d.mkv', 'e-sample.mkv', 'f.exe', 'g.epub', 'sampler.mp3'].map((path, size) => ({ path, size }))
  assert.deepEqual(searchable(files), ['sampler.mp3', 'g.epub', 'c.mp3', 'a.mkv'])
  assert.equal(searchable(Array.from({ length: 500 }, (_, size) => ({ path: `${size}.mp3`, size }))).length, MAX_ENTRIES)
})

test('contents', () => {
  const files = [['a.mkv', 9], ['b.mkv', 10], ['sample.mkv', 99], ['b.srt', 1]].map(([path, size]) => ({ path: String(path), size: Number(size) }))
  assert.deepEqual(contentsOf(files), { videos: 2, largestVideo: 10, subtitles: true, programs: false })
  assert.deepEqual(contentsOf([{ path: 'Film.mkv.exe', size: 5 }]), { videos: 0, largestVideo: 0, subtitles: false, programs: true })
})
