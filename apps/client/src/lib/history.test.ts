import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CachedTorrent, HistoryData } from '@magplay/api-contract'
import { browserHistory } from './history.ts'

const torrent = { infoHash: 'show', lastUsed: 500, videos: [{ idx: 0, name: 'Film.mp4', season: null, episode: null }] } as CachedTorrent

test('a browser keeps its own history, and undoes without losing what another tab saved', async () => {
  let stored: HistoryData | null = null
  const storage = { read: () => structuredClone(stored), write: (data: HistoryData) => { stored = structuredClone(data) } }
  const one = browserHistory(storage, () => Promise.resolve([torrent]))
  const two = browserHistory(storage, () => Promise.resolve([torrent]))
  await one.save('show', 0, { position: 30, duration: 90, completed: false })
  assert.equal((await two.lists()).continueWatching[0]?.next.position, 30)
  const restore = await one.remove({ list: 'continue' })
  assert.deepEqual(await two.lists(), { continueWatching: [], recent: [] })
  await two.save('other', 0, { position: 10, duration: 90, completed: false })
  await restore()
  assert.equal((await one.lists()).continueWatching.length, 1)
  assert.equal((await one.progress('other'))[0]?.position, 10)
})

test('blocked or malformed browser storage reads as no history', async () => {
  const history = browserHistory({ read: () => 'nonsense', write: () => {} }, () => Promise.resolve([torrent]))
  assert.deepEqual(await history.progress('show'), {})
  await history.save('show', 0, { position: 30, duration: 90, completed: false })
  assert.equal((await history.lists()).recent.length, 1)
})
