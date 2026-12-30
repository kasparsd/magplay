import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asMagnet, magnetInfoHash } from './magnet.ts'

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

// The same 20 bytes written both ways, checked against parse-torrent
const hexPair = '0102030405060708090a0b0c0d0e0f1011121314'
const base32Pair = 'AEBAGBAFAYDQQCIKBMGA2DQPCAIREEYU'

test('a magnet link\'s info hash is hex, whether written as hex or base32', () => {
  for (const hash of [hexPair, hexPair.toUpperCase(), base32Pair, base32Pair.toLowerCase()]) {
    assert.equal(magnetInfoHash(`magnet:?xt=urn:btih:${hash}&dn=Example`), hexPair, hash)
    assert.equal(magnetInfoHash(`magnet:?dn=Example&xt=urn:BTIH:${hash}`), hexPair, hash)
  }
  for (const magnet of [
    'magnet:?dn=Example', `magnet:?xt=urn:btih:${hexPair}0`, `magnet:?xt=urn:btih:${base32Pair}A`,
    `magnet:?xt=urn:btih:${base32Pair.slice(1)}`, `magnet:?xt=urn:btih:${base32Pair.slice(1)}8`,
    `magnet:?xt=urn:btmh:1220${'a'.repeat(64)}`
  ]) assert.equal(magnetInfoHash(magnet), null, magnet)
})
