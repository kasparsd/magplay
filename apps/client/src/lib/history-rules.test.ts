import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continueWith, listMembers, recentLists } from '@magplay/api-contract'
import type { CachedTorrent, HistoryData, ProgressUpdate } from '@magplay/api-contract'

const at = (position: number, completed = false): ProgressUpdate => ({ position, duration: 90, completed })
const episode = (idx: number) => ({ idx, name: `Show.S01E0${idx + 1}.mp4`, season: 1, episode: idx + 1, isAudio: false })
const movie = (idx: number) => ({ idx, name: `Film ${idx}.mp4`, season: null, episode: null, isAudio: false })
const track = (idx: number) => ({ idx, name: `0${idx + 1}.mp3`, season: null, episode: null, isAudio: true })
const cached = (infoHash: string, playable: CachedTorrent['playable'], lastUsed = 500) => ({ infoHash, lastUsed, playable }) as CachedTorrent
const empty = (): HistoryData => ({ torrents: {} })
function save (data: HistoryData, ih: string, idx: number, update: ProgressUpdate, now: number): void {
  (data.torrents[ih] ??= { files: {} }).files[idx] = { ...update, at: now }
}

/** The history after saving each [file, position, completed] in order. */
function watched (...saves: Array<[number, number, boolean?]>): HistoryData {
  const data = empty()
  saves.forEach(([idx, position, completed], i) => { save(data, 'show', idx, at(position, completed), i + 1) })
  return data
}
const next = (data: HistoryData, videos = [episode(0), episode(1), episode(2)]) => {
  const found = continueWith(videos, data.torrents.show?.files ?? {})
  return found && [found.file.idx, found.position, found.after?.idx ?? null]
}

test('carry on with the unfinished file, else the episode after a finished one', () => {
  assert.equal(next(empty()), null)
  assert.deepEqual(next(watched([1, 30])), [1, 30, null])
  assert.deepEqual(next(watched([0, 90, true])), [1, 0, 0])
  assert.deepEqual(next(watched([1, 40], [0, 90, true])), [1, 40, 0], 'the next one resumes where it was')
  assert.deepEqual(next(watched([0, 90, true], [1, 1])), [1, 0, 0], 'barely started after the previous one')
  assert.equal(next(watched([2, 90, true])), null, 'the last episode')
  assert.equal(next(watched([0, 1])), null, 'opened and left')
  assert.equal(continueWith([movie(0), movie(1)], watched([0, 90, true]).torrents.show?.files ?? {}), null, 'only episodes have a next one')
})

test('audio tracks follow each other; a short one starts over', () => {
  const album = [track(0), track(1), track(2)]
  const carryOn = (duration: number, ...saves: Array<[number, number, boolean?]>) => {
    const data = empty()
    saves.forEach(([idx, position, completed], i) => { save(data, 'show', idx, { position, duration, completed: !!completed }, i + 1) })
    const found = continueWith(album, data.torrents.show?.files ?? {})
    return found && [found.file.idx, found.position, found.after?.idx ?? null]
  }
  assert.equal(carryOn(200), null)
  assert.deepEqual(carryOn(200, [1, 90]), [1, 0, null], 'a song')
  assert.deepEqual(carryOn(3600, [1, 900]), [1, 900, null], 'a long chapter')
  assert.deepEqual(carryOn(200, [1, 1]), [1, 0, null], 'barely started, with nothing before it')
  assert.deepEqual(carryOn(200, [0, 200, true]), [1, 0, 0])
  assert.deepEqual(carryOn(3600, [1, 900], [0, 3600, true]), [1, 900, 0], 'the next one resumes where it was')
  assert.equal(carryOn(200, [2, 200, true]), null, 'the last track')
})

test('a home row says whether its file is audio', () => {
  const data = watched([0, 30])
  const [row] = recentLists(data, [cached('show', [track(0)])]).continueWatching
  assert.deepEqual([row?.next.isAudio, row?.next.position], [true, 0])
  data.torrents.show!.files[0]!.completed = true
  assert.equal(recentLists(data, [cached('show', [track(0)])]).recent[0]?.played?.isAudio, true)
})

test('a torrent is in one list at most; removal lasts until it is used again', () => {
  const data = watched([0, 30])
  const list = [cached('show', [episode(0)]), cached('film', [movie(0)])]
  const ids = () => {
    const lists = recentLists(data, list)
    return [lists.continueWatching.map(t => t.infoHash), lists.recent.map(t => t.infoHash)]
  }
  assert.deepEqual(ids(), [['show'], ['film']])
  assert.deepEqual(listMembers(data, list, 'continue').map(t => t.infoHash), ['show'])
  data.torrents.show!.removed = 500
  assert.deepEqual(ids(), [[], ['film']])
  list[0]!.lastUsed = 501
  assert.deepEqual(ids(), [['show'], ['film']])
})
