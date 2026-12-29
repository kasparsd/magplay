import { test } from 'node:test'
import assert from 'node:assert/strict'
import { feed, escape, iso8601, magnet, rfc2822 } from './torznab.ts'

test('dates around leap years', () => {
  const cases: Array<[number, string, string]> = [
    [0, 'Thu, 01 Jan 1970 00:00:00 +0000', '1970-01-01T00:00:00Z'],
    [-1, 'Wed, 31 Dec 1969 23:59:59 +0000', '1969-12-31T23:59:59Z'],
    [951_782_400, 'Tue, 29 Feb 2000 00:00:00 +0000', '2000-02-29T00:00:00Z'],
    [951_868_800, 'Wed, 01 Mar 2000 00:00:00 +0000', '2000-03-01T00:00:00Z'],
    [1_709_251_199, 'Thu, 29 Feb 2024 23:59:59 +0000', '2024-02-29T23:59:59Z'],
    [1_735_689_599, 'Tue, 31 Dec 2024 23:59:59 +0000', '2024-12-31T23:59:59Z'],
    [4_107_542_400, 'Mon, 01 Mar 2100 00:00:00 +0000', '2100-03-01T00:00:00Z'],
  ]
  for (const [unix, rfc, iso] of cases) {
    assert.equal(rfc2822(unix), rfc)
    assert.equal(iso8601(unix), iso)
  }
})

test('escapes and drops illegal characters', () => {
  assert.equal(escape('a&<">]]>\u0000\u001b\ufffe\n🎬\''), 'a&amp;&lt;&quot;&gt;]]&gt; 🎬\'')
  assert.equal(escape('a\ud800b\udc00c\uffff'), 'abc')
})

test('magnets encode every reserved byte and survive lone surrogates', () => {
  const torrent = { hash: 'ab'.repeat(20), name: 'aZ0-._~ !\'()*&é\ud800', size: 5, files: 1, category: 8000, swarm: null, added: 0, checked: 0, contents: null, hashV2: null }
  assert.equal(magnet(torrent), `magnet:?xt=urn:btih:${torrent.hash}&dn=aZ0-._~%20%21%27%28%29%2A%26%C3%A9%EF%BF%BD&xl=5`)
  const hashV2 = 'cd'.repeat(32)
  const v2 = { ...torrent, name: 'x', hashV2 }
  assert.equal(magnet(v2), `magnet:?xt=urn:btmh:1220${hashV2}&dn=x&xl=5`)
  assert.ok(!feed([v2]).includes('infohash') && feed([v2]).includes(`>${hashV2}</guid>`))
})
