import { test } from 'node:test'
import assert from 'node:assert/strict'
import { banned, classify, refine } from './classify.ts'

const files = (...list: Array<[string, number]>) => list.map(([path, size]) => ({ path, size }))

test('by files', () => {
  const cases: Array<[string, Array<[string, number]>, number]> = [
    ['Show.S01E02.1080p', [['a.mkv', 900], ['b.zip', 1]], 5040],
    ['Show 1x02', [['a.avi', 1]], 5000],
    ['Show Season 2 480p', [['a.mp4', 1]], 5030],
    ['Show S1 1080p', [['a.mkv', 1]], 5040],
    ['Some Album S1', [['01.flac', 50]], 3000],
    ['Tool S1', [['setup.exe', 5]], 4000],
    ['Show Complete Series 2160p', [['a.mp4', 1]], 5045],
    ['Film.2008.1920x1080.3D', [['a.mkv', 1]], 2060],
    ['Film UHD BluRay 1080p', [['a.mkv', 1]], 2040],
    ['Film', [['a.mkv', 1]], 2000],
    ['Some Album', [['01.flac', 50], ['cover.jpg', 1]], 3000],
    ['Some Story', [['book.m4b', 50]], 3030],
    ['Manual', [['a.pdf', 5]], 7020],
    ['Issue 1', [['a.cbz', 5]], 7030],
    ['Tool', [['setup.exe', 5], ['readme.pdf', 1]], 4000],
    ['Game [FitGirl Repack]', [['data.bin', 5]], 4050],
    ['Game-CODEX', [['game.iso', 5]], 4050],
    ['Film 2004', [['disc.iso', 5]], 2000],
    ['Show.S01', [['a.r00', 5], ['a.r01', 5]], 5000],
    ['Holiday photos', [['a.zip', 5]], 8000],
  ]
  for (const [name, list, expected] of cases) assert.equal(classify(name, files(...list)), expected, name)
})

test('by name alone', () => {
  const cases: Array<[string, number]> = [
    ['Show.S01E02.720p.mkv', 5040],
    ['Film.2008.BluRay.x264', 2000],
    ['Film (2021) 1080p WEB-DL H264.AAC', 2040],
    ['Film.avi', 2000],
    ['Show S1 1080p', 5040],
    ['Galaxy S9 Holder', 8000], // one digit names a season only in a video
    ['Some.Album.2001.FLAC', 3000],
    ['VA - Hits', 3000],
    ['A Story (Unabridged)', 3030],
    ['Manual.epub', 7020],
    ['Something', 8000],
    ['Sex and the City S01E02', 5000],
    ['Moby Dick 1956 1080p', 2040],
    ['Benedict Cumberbatch Interview', 8000],
    ['Something XXX 1080p', 6000],
    ['', 8000],
  ]
  for (const [name, expected] of cases) assert.equal(classify(name, []), expected, name)
})

test('refines broad ids only', () => {
  assert.equal(refine(2000, 'Film 720p'), 2040)
  assert.equal(refine(5000, 'Show 4K'), 5045)
  assert.equal(refine(2000, 'Film'), 2000)
  assert.equal(refine(2045, 'Film 720p'), 2045)
  assert.equal(refine(3000, 'Story audiobook'), 3030)
  assert.equal(refine(4000, 'Game [DODI Repack]'), 4050)
  assert.equal(refine(8000, 'Film 720p'), 8000)
})

// Only the mildest keywords: this checks the matching rules, not the list.
test('banned matching rules', () => {
  assert.ok(banned('x underage x', []))
  assert.ok(banned('ok', files(['dir/Under_thing/UNDERAGE.txt', 1])))
  // Whole words only.
  assert.ok(!banned('underaged underages', []))
  // A digit, then optional separators; "25" is not in the list and 5 doesn't start its word.
  assert.ok(banned('9yo', []) && banned('12 y o', []) && banned('17-yo', []) && banned('9y o', []))
  assert.ok(!banned('25yo', []) && !banned('yo 9', []) && !banned('9 yoyo', []))
})

test('words keep vowel marks and other numerics', () => {
  // A Devanagari vowel sign is Alphabetic though it is not a letter: it doesn't split a word.
  assert.equal(classify('xxx\u093e', []), 8000)
  assert.equal(classify('xxx\u0301', []), 6000)
  assert.equal(classify('xxx\u00b2', []), 8000)
})

test('a banned keyword with a wildcard inside also matches when its words are joined', () => {
  assert.equal(banned('kiddyporn', []), true)
  assert.equal(banned('kiddy porn', []), true)
  assert.equal(banned('kiddy pool', []), false)
})
