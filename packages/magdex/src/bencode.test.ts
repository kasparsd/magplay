import { randomBytes, randomInt } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bytes, encode, entries, get, int, list, parse, split } from './bencode.ts'
import type { Encodable, Value } from './bencode.ts'

function decode (value: Value): Encodable {
  const number = int(value)
  if (number !== undefined) return number
  const text = bytes(value)
  if (text) return text
  const items = list(value)
  if (items) return [...items].map(decode)
  return Object.fromEntries([...entries(value)].map(([key, item]) => [key.toString('latin1'), decode(item)]))
}

const SAMPLE = Buffer.from('d1:ad2:id3:abc4:porti6881ee1:lli-5ei0eli9007199254740991ee0:e1:y1:qe')

test('round trip', () => {
  const value = parse(SAMPLE)!
  assert.deepEqual(encode(decode(value)), SAMPLE)
  assert.equal(int(get(get(value, 'a'), 'port')), 6881)
  assert.equal(get(value, 'a')!.toString(), 'd2:id3:abc4:porti6881ee')
  assert.equal(bytes(get(value, 'y'))!.toString(), 'q')
  assert.equal(get(value, 'z'), undefined)
  const [first, rest] = split(Buffer.from('i1etail'))!
  assert.deepEqual([int(first), rest.toString()], [1, 'tail'])
})

test('malformed input is refused', () => {
  const bad = [
    '', 'i', 'ie', 'i-e', 'i-0e', 'i03e', 'i+1e', 'i9007199254740992e', 'i-9007199254740992e', 'i9223372036854775807e',
    '5:abc', '05:abcde', '-1:a', '99999999999999999999:a', '18446744073709551615:a', 'l', 'li1e', 'd1:a', 'di1e1:ae', 'd1:ae',
    'x', 'i1ei1e', 'lee',
  ]
  for (const data of bad) assert.equal(parse(Buffer.from(data)), undefined, data)
  const nested = (depth: number): Buffer => Buffer.from('l'.repeat(depth) + 'e'.repeat(depth))
  assert.ok(parse(nested(32)))
  assert.equal(parse(nested(33)), undefined)
  assert.equal(parse(Buffer.alloc(1 << 20, 'l')), undefined)
})

test('mutations never throw', () => {
  const alphabet = Buffer.from('ilde0123456789:-x\xff', 'latin1')
  for (let round = 0; round < 20_000; round++) {
    const data = Buffer.from(SAMPLE)
    for (let i = randomInt(1, 5); i > 0; i--) data[randomInt(data.length)] = alphabet[randomInt(alphabet.length)]!
    const value = parse(data.subarray(0, randomInt(data.length + 1)))
    if (value) decode(value)
    parse(randomBytes(24))
  }
})
