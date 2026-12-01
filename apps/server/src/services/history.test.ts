import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHistory } from './history.ts'

const a = 'a'.repeat(40)
const b = 'b'.repeat(40)
const at = (position: number) => ({ position, duration: 90, completed: false })

function setup (t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-history-'))
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }) })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const file = path.join(dir, 'state.json')
  return { file, history: createHistory({ file }) }
}

test('positions are written together a while later, or on close, and survive a restart', t => {
  const { file, history } = setup(t)
  history.save(a, 0, at(10))
  history.save(a, 1, at(20))
  assert.equal(fs.existsSync(file), false)
  t.mock.timers.tick(10_000)
  assert.equal(createHistory({ file }).progress(a)[1]?.position, 20)
  history.save(a, 1, at(30))
  history.close()
  assert.deepEqual(createHistory({ file }).progress(a)[1], { ...at(30), at: 11_000 })
})

test('forgetting writes at once, and is undone once', t => {
  const { file, history } = setup(t)
  for (const ih of [a, b]) history.save(ih, 0, at(10))
  const id = history.forget(a)
  assert.deepEqual(createHistory({ file }).progress(a), {})
  assert.equal(createHistory({ file }).progress(b)[0]?.position, 10)
  assert.equal(history.undo(id), true)
  assert.equal(createHistory({ file }).progress(a)[0]?.position, 10)
  assert.equal(history.undo(id), false)
})

test('only the last twenty changes can be undone', t => {
  const { history } = setup(t)
  const first = history.forget()
  for (let i = 0; i < 20; i++) history.forget()
  assert.equal(history.undo(first), false)
})

test('an unreadable or odd file starts empty, and bad entries are dropped', t => {
  const { file } = setup(t)
  for (const text of ['{nope', '[]', '{"torrents":3}']) {
    fs.writeFileSync(file, text)
    assert.deepEqual(createHistory({ file }).progress(a), {}, text)
  }
  fs.writeFileSync(file, JSON.stringify({ torrents: { [a]: { files: { 0: { position: 'x' }, 1: { ...at(10), at: 5 } } }, [b]: null } }))
  assert.deepEqual(Object.keys(createHistory({ file }).progress(a)), ['1'])
})

test('a failed write is not thrown at playback', t => {
  const { file } = setup(t)
  fs.mkdirSync(file) // a folder where the file belongs
  const history = createHistory({ file })
  history.save(a, 0, at(10))
  assert.doesNotThrow(() => { history.close() })
  assert.equal(history.progress(a)[0]?.position, 10)
})
