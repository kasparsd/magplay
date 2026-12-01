import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asMagnet } from './magnet.ts'

const hex = '0123456789abcdef0123456789abcdef01234567'
const base32 = 'abcdefghijklmnopqrstuvwxyz234567'

test('a magnet link is used as typed', () => {
  const magnet = `magnet:?xt=urn:btih:${hex}&dn=Example&tr=udp%3A%2F%2Ftracker.example%3A80`
  assert.equal(asMagnet(`  ${magnet}  `), magnet)
  assert.equal(asMagnet('MAGNET:?dn=Broken'), 'MAGNET:?dn=Broken') // validated where it is read
})

test('a bare info hash, hex or base32 in any case, becomes a magnet link', () => {
  assert.equal(asMagnet(` ${hex.toUpperCase()}\n`), `magnet:?xt=urn:btih:${hex}`)
  assert.equal(asMagnet(base32.toUpperCase()), `magnet:?xt=urn:btih:${base32}`)
})

test('anything else is a title to search for', () => {
  for (const q of [
    '', 'Big Buck Bunny',
    hex.slice(1), `${hex}0`, `${hex} 1080p`, `urn:btih:${hex}`, 'g'.repeat(40),
    'a'.repeat(64), // a BitTorrent v2 hash, which the engine cannot load
    'a'.repeat(32), // letters only: more likely a word than a hash
    `${base32.slice(1)}8` // 8 is not base32
  ]) assert.equal(asMagnet(q), null, q)
})
