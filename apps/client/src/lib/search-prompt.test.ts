import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StatusCheck } from '@magplay/api-contract'
import { emptyIndexNote, offersBuiltIn, searchPlaceholder } from './search-prompt.ts'

const check = (id: string): StatusCheck => ({ id, label: id, required: true, level: 'error' })

test('the search box offers keyword search only with a configured source', () => {
  assert.equal(searchPlaceholder([check('sources'), check('disk')]), 'Paste a magnet link or hash…')
  // A failing source is still configured
  assert.equal(searchPlaceholder([check('source:env-0'), check('disk')]), 'Search, magnet link or hash…')
})

test('the built-in index is offered only while off and not set by the environment', () => {
  const settings = (value: boolean, source: 'env' | 'saved' | 'default') => ({ values: { 'magdex.enabled': value }, meta: { 'magdex.enabled': { source } } })
  assert.equal(offersBuiltIn(settings(false, 'default')), true)
  assert.equal(offersBuiltIn(settings(false, 'saved')), true)
  assert.equal(offersBuiltIn(settings(false, 'env')), false)
  assert.equal(offersBuiltIn(settings(true, 'saved')), false)
})

test('no matches in the built-in index alone reads as still filling', () => {
  const only = { name: 'Built-in index', ok: true as const, count: 0, ms: 1 }
  const magdex: StatusCheck = { ...check('magdex'), level: 'ok', value: '12 torrents' }
  assert.equal(emptyIndexNote([only], [magdex]), 'Nothing found yet. The built-in index is still filling: 12 torrents so far.')
  assert.equal(emptyIndexNote([only], []), 'Nothing found yet. The built-in index is still filling.')
  assert.equal(emptyIndexNote([only, { ...only, name: 'other' }], [magdex]), null)
  assert.equal(emptyIndexNote([{ name: 'Built-in index', ok: false, error: 'still starting', ms: 1 }], [magdex]), null)
  assert.equal(emptyIndexNote([], [magdex]), null)
})
