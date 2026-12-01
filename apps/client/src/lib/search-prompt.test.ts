import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StatusCheck } from '@magplay/api-contract'
import { searchPlaceholder } from './search-prompt.ts'

const check = (id: string): StatusCheck => ({ id, label: id, required: true, level: 'error' })

test('the search box offers keyword search only with a configured source', () => {
  assert.equal(searchPlaceholder([check('sources'), check('disk')]), 'Paste a magnet link or hash…')
  // A failing source is still configured
  assert.equal(searchPlaceholder([check('source:env-0'), check('disk')]), 'Search, magnet link or hash…')
})
