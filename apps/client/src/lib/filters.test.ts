import { test } from 'node:test'
import assert from 'node:assert/strict'
import { badges } from '@magplay/release-info'
import type { PlaybackDevice } from '@magplay/release-info'
import { applyFilters, countChoices, isFiltered, parseFilters, parseList, QUALITY } from './filters.ts'
import type { Filterable, Filters } from './filters.ts'

const device: PlaybackDevice = { caps: { h264: true, aac: true }, serverConversion: true, transcoding: false }
const release = (title: string, gb: number | null, seeders = 1): Filterable & { title: string } =>
  ({ title, ...badges(title), size: gb == null ? null : gb * 1e9, seeders })
const items = [
  release('A.1080p.x264.AAC', 4), release('B.2160p.HEVC', 18), release('C.720p.x264', 1),
  release('D.soundtrack', null), release('E.1080p.x264', 7),
]
const none: Filters = { play: [], res: [], size: '', sort: 'seeders' }
const titles = (f: Partial<Filters>): string => applyFilters(items, { ...none, ...f }, device).map(r => r.title[0]).join('')

test('choices in a group widen the result; groups narrow it', () => {
  assert.equal(titles({}), 'ABCDE')
  assert.equal(titles({ play: ['yes'] }), 'ACE')
  assert.equal(titles({ play: ['no', 'unknown'] }), 'BD')
  assert.equal(titles({ res: ['1080p', '720p'] }), 'ACE')
  assert.equal(titles({ res: ['other'] }), 'D')
  assert.equal(titles({ res: ['1080p'], size: '5' }), 'A')
})

test('a release of unknown size passes only "any size", and sorts last either way', () => {
  assert.equal(titles({ size: '15' }), 'ACE')
  assert.equal(titles({ sort: 'small' }), 'CAEBD')
  assert.equal(titles({ sort: 'large' }), 'BEACD')
  assert.equal(items[0]!.title[0], 'A') // sorting leaves the list given alone
})

test('counts apply the other groups, not their own', () => {
  const counts = countChoices(items, 'res', { ...none, play: ['yes'], res: ['720p'] }, device)
  assert.deepEqual(Object.fromEntries(counts), { '2160p': 0, '1440p': 0, '1080p': 2, '720p': 1, sd: 0, other: 0 })
  assert.equal(countChoices(items, 'size', { ...none, size: '2' }, device).get(''), 5)
})

test('URL values: unknown ones are dropped and lists keep the choices’ order', () => {
  assert.deepEqual(parseList('720p,bogus,2160p,720p', QUALITY), ['2160p', '720p'])
  const f = parseFilters({ play: 'maybe', res: '', size: '3', sort: 'random' })
  assert.deepEqual(f, none)
  assert.equal(isFiltered({ ...f, sort: 'small' }), false)
  assert.equal(isFiltered({ ...f, size: '2' }), true)
})
