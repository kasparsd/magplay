import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { IncomingMessage } from 'node:http'
import { openDatabase } from '../db.ts'
import { createUsers } from './users.ts'

function setup (t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-users-'))
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }) })
  const db = openDatabase(dir)
  return { db, users: createUsers(db) }
}
const request = (headers: Record<string, string> = {}) => ({ headers }) as IncomingMessage

test('one user needs no sign-in; with more, a session says who it is and only its hash is kept', t => {
  const { db, users } = setup(t)
  assert.equal(users.userFor(request())?.name, 'magplay')
  const two = users.create(' Two ')
  assert.equal(users.userFor(request()), null)
  const token = users.signIn(two.id, { deviceId: 'tv' })
  assert.equal(users.userFor(request({ cookie: `a=1; magplay_user=${token}` }))?.id, two.id)
  assert.equal(users.userFor(request({ authorization: `MediaBrowser Client="x", Token="${token}"` }))?.id, two.id)
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM sessions').all()).includes(token))
  users.signIn(two.id, { deviceId: 'tv' })
  assert.equal(users.userFor(request({ 'x-emby-token': token })), null, 'a new sign-in ends the device’s earlier one')
})

test('names are unique ignoring case, the last user stays, and deleting takes their things', t => {
  const { db, users } = setup(t)
  const first = users.list()[0]!
  assert.throws(() => users.create('MagPlay'), /taken/)
  assert.throws(() => users.create(''), /characters/)
  assert.throws(() => { users.remove(first.id) }, /last user/)
  const two = users.create('Two')
  assert.deepEqual(users.update(two.id, { face: 7 }), { id: two.id, name: 'Two', face: 7 })
  assert.throws(() => users.update(two.id, { face: 9 }), /face/)
  users.setMeta(two.id, '', 'plugin.x', { a: 1 })
  assert.deepEqual(users.meta(two.id, ''), { 'plugin.x': { a: 1 } })
  assert.throws(() => { users.setMeta(two.id, '', 'plain', 1) }, /namespaced/)
  const list = users.createList(two.id, { kind: 'watchlist', name: undefined, public: false })
  assert.equal(users.createList(two.id, { kind: 'watchlist', name: 'other', public: false }).id, list.id)
  users.addToList(two.id, list.id, 'name:a:')
  users.addToList(two.id, list.id, 'name:b:')
  assert.deepEqual(users.lists(two.id)[0]?.items, ['name:a:', 'name:b:'])
  assert.deepEqual(users.lists(first.id), [], 'private')
  assert.throws(() => { users.removeList(first.id, list.id) }, /No such list/)
  users.remove(two.id)
  for (const table of ['meta', 'lists', 'list_items']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, 0, table)
})
