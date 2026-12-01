import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continueWith, forgetPositions, listMembers, recentLists, removeTorrents, saveProgress } from '@magplay/api-contract'
import type { CachedTorrent, HistoryData, ProgressUpdate } from '@magplay/api-contract'

const at = (position: number, completed = false): ProgressUpdate => ({ position, duration: 90, completed })
const episode = (idx: number) => ({ idx, name: `Show.S01E0${idx + 1}.mp4`, season: 1, episode: idx + 1 })
const movie = (idx: number) => ({ idx, name: `Film ${idx}.mp4`, season: null, episode: null })
const cached = (infoHash: string, videos: CachedTorrent['videos'], lastUsed = 500) => ({ infoHash, lastUsed, videos }) as CachedTorrent
const empty = (): HistoryData => ({ torrents: {} })

/** The history after saving each [file, position, completed] in order. */
function watched (...saves: Array<[number, number, boolean?]>): HistoryData {
  const data = empty()
  saves.forEach(([idx, position, completed], i) => { saveProgress(data, 'show', idx, at(position, completed), i + 1) })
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

test('a torrent is in one list at most; removal lasts until it is used again', () => {
  const data = watched([0, 30])
  const list = [cached('show', [episode(0)]), cached('film', [movie(0)])]
  const ids = () => {
    const lists = recentLists(data, list)
    return [lists.continueWatching.map(t => t.infoHash), lists.recent.map(t => t.infoHash)]
  }
  assert.deepEqual(ids(), [['show'], ['film']])
  assert.deepEqual(listMembers(data, list, 'continue').map(t => t.infoHash), ['show'])
  const restore = removeTorrents(data, listMembers(data, list, 'continue'))
  assert.deepEqual(ids(), [[], ['film']])
  assert.equal(data.torrents.show?.files[0]?.position, 30, 'the position is kept')
  list[0]!.lastUsed = 501
  assert.deepEqual(ids(), [['show'], ['film']])
  list[0]!.lastUsed = 500
  restore(data)
  assert.deepEqual(ids(), [['show'], ['film']])
})

test('forgetting a file, a torrent or everything can be restored without overwriting newer progress', () => {
  const data = watched([0, 10], [1, 20])
  saveProgress(data, 'other', 0, at(30), 3)
  forgetPositions(data, 'show', 0)
  assert.deepEqual(Object.keys(data.torrents.show!.files), ['1'])
  const restore = forgetPositions(data)
  assert.deepEqual(data.torrents, {})
  saveProgress(data, 'show', 1, at(50), 9)
  restore(data)
  assert.equal(data.torrents.show?.files[1]?.position, 50)
  assert.equal(data.torrents.other?.files[0]?.position, 30)
})

test('the torrent changed longest ago makes room for a new one', () => {
  const data = empty()
  for (let i = 0; i <= 2000; i++) saveProgress(data, `t${i}`, 0, at(10), i + 1)
  assert.equal(Object.keys(data.torrents).length, 2000)
  assert.equal(data.torrents.t0, undefined)
})
