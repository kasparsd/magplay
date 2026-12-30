import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CachedTorrent } from '@magplay/api-contract'
import { openDatabase } from '../db.ts'
import { createHistory } from './history.ts'
import { createUsers } from './users.ts'

const a = 'a'.repeat(40)
const b = 'b'.repeat(40)
const at = (position: number, completed = false) => ({ position, duration: 90, completed })
const film = (infoHash: string, torrentName = 'Big.Buck.Bunny.2008.1080p') => ({ infoHash, idx: 0, name: 'film.mp4', torrentName, season: null, episode: null })
const work = 'name:big buck bunny:2008'

function setup (t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-history-'))
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }) })
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const db = openDatabase(dir)
  const users = createUsers(db)
  const one = users.list()[0]!.id
  const two = users.create('Two').id
  return { dir, db, users, one, two, history: createHistory({ db }) }
}

test('each user has their own positions, and they survive a restart', t => {
  const { dir, history, one, two } = setup(t)
  history.save(one, a, 0, at(10))
  history.save(two, a, 0, at(50))
  const reopened = createHistory({ db: openDatabase(dir) })
  assert.equal(reopened.progress(one, a)[0]?.position, 10)
  assert.equal(reopened.progress(two, a)[0]?.position, 50)
})

test('forgetting takes positions and plays, keeps favorites, and is undone once', t => {
  const { db, history, one, two } = setup(t)
  history.see(film(a))
  history.mark(one, work, { favorite: true })
  history.save(one, a, 0, at(90, true))
  history.save(two, a, 0, at(10))
  const id = history.forget(one, a)
  assert.deepEqual(history.progress(one, a), {})
  assert.deepEqual([history.state(one, work).watched, history.state(one, work).favorite], [false, true])
  assert.equal(history.progress(two, a)[0]?.position, 10)
  assert.equal(history.undo(two, id), false, 'only its owner')
  assert.equal(history.undo(one, id), true)
  assert.equal(history.state(one, work).playCount, 1)
  assert.equal(history.undo(one, id), false)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plays').get()!.n, 2)
})

test('a viewing is one play; coming back later or starting over is another', t => {
  const { db, history, one } = setup(t)
  const plays = () => db.prepare('SELECT COUNT(*) AS n FROM plays').get()!.n
  history.save(one, a, 0, at(10))
  t.mock.timers.tick(60_000)
  history.save(one, a, 0, at(90, true))
  assert.equal(plays(), 1)
  history.save(one, a, 0, at(10))
  assert.equal(plays(), 2)
  t.mock.timers.tick(31 * 60_000)
  history.save(one, a, 0, at(20))
  assert.equal(plays(), 3)
})

test('releases of a film share watched and favorite; the later of a play and a mark wins', t => {
  const { history, one } = setup(t)
  history.see(film(a))
  history.see(film(b, 'Big Buck Bunny (2008) 720p'))
  history.save(one, a, 0, at(90, true))
  assert.equal(history.state(one, work).watched, true)
  assert.equal(history.state(one, work).position, 0)
  t.mock.timers.tick(1000)
  history.mark(one, work, { watched: false })
  assert.equal(history.state(one, work).watched, false)
  assert.equal(history.progress(one, b)[0]?.completed, false)
  t.mock.timers.tick(1000)
  history.save(one, b, 0, at(30))
  assert.equal(history.progress(one, b)[0]?.position, 30)
  assert.equal(history.state(one, work).position, 30)
  assert.deepEqual(history.resume(one).map(w => [w.work, w.releases.length]), [[work, 2]])
})

test('removing from the home page lasts until the torrent is used again', t => {
  const { history, one, two } = setup(t)
  const cached = [{ infoHash: a, lastUsed: 500, playable: [{ idx: 0, name: 'film.mp4', season: null, episode: null, isAudio: false }] }] as unknown as CachedTorrent[]
  const listed = (user: string) => history.lists(user, cached).recent.length
  const id = history.remove(one, cached, { infoHash: a })
  assert.deepEqual([listed(one), listed(two)], [0, 1])
  history.undo(one, id)
  assert.equal(listed(one), 1)
})

test('a soundtrack played from a film\'s torrent says nothing about the film', t => {
  const { history, one } = setup(t)
  const releases = [{ id: 'r', label: 'Big Buck Bunny 2008', size: null, infoHash: a, magnet: null, linkId: null }]
  history.see(film(a))
  history.save(one, a, 0, at(30))
  history.seeOther(a, 1)
  t.mock.timers.tick(1000)
  history.save(one, a, 1, at(90, true))
  const { watched, playCount, position } = history.state(one, work, releases)
  assert.deepEqual({ watched, playCount, position }, { watched: false, playCount: 0, position: 30 })
  t.mock.timers.tick(1000)
  history.save(one, a, 1, at(20))
  assert.equal(history.state(one, work, releases).position, 30)
  assert.deepEqual(history.resume(one).map(w => w.work), [work])
  assert.equal(history.progress(one, a)[1]?.position, 20, 'the track keeps its own position')
})
