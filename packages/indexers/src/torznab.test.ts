import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTorznabSource, parseTorznabCaps, parseTorznabFeed } from './torznab.ts'
import { SourceError } from './errors.ts'
import { fixture, mockFetch } from './test-helpers.ts'
import type { MockHandler } from './test-helpers.ts'

const SAMPLE_HASH = 'd797d14fb859b0f4f70e6081080ff28135830522'

test('BitMagnet: real feed, infohash as guid, missing seeders kept as null', () => {
  const results = parseTorznabFeed(fixture('bitmagnet.xml'), 'bitmagnet')
  assert.equal(results.length, 3)
  const sample = results.find(r => r.infoHash === SAMPLE_HASH)!
  assert.equal(sample.title, 'Big Buck Bunny.S01.COMPLETE.720p.BluRay.x264-OpenContent')
  assert.match(sample.magnet!, /^magnet:\?xt=urn:btih:d797d14f/)
  assert.equal(sample.link, null)
  assert.ok(sample.size! > 800e6)
  assert.deepEqual(sample.sources, ['bitmagnet'])
  const noSeeders = results.find(r => r.title.includes('2160p'))!
  assert.equal(noSeeders.seeders, null)
  assert.ok(noSeeders.magnet)
})

test('Jackett: raw magnet from magneturl, /dl/ proxy only when there is no magnet, tracker page guid ignored', () => {
  const results = parseTorznabFeed(fixture('jackett.xml'), 'Jackett')
  assert.equal(results.length, 3)
  const [publicTracker, privateTracker, magnetOnly] = results as [typeof results[0], typeof results[0], typeof results[0]]
  assert.equal(publicTracker.infoHash, SAMPLE_HASH) // upper-case infohash normalized
  assert.match(publicTracker.magnet!, /^magnet:/)
  assert.equal(publicTracker.link, null)
  assert.equal(publicTracker.seeders, 50)
  assert.equal(publicTracker.size, 828725915) // from <size>, not a torznab attr

  assert.equal(privateTracker.infoHash, null)
  assert.equal(privateTracker.magnet, null)
  assert.match(privateTracker.link!, /^http:\/\/jackett:9117\/dl\/privatetracker\//)

  assert.deepEqual(results.map(r => r.sources[0]), ['Jackett/Public Tracker', 'Jackett/Private Tracker', 'Jackett/Magnet Site'])
  assert.equal(magnetOnly.infoHash, '2222222222222222222222222222222222222222')
  assert.equal(magnetOnly.seeders, null)
})

test('numeric titles stay strings and items without a title or any link are dropped', () => {
  const xml = `<rss><channel>
    <item><title>1234</title><guid isPermaLink="false">fedcba9876543210fedcba9876543210fedcba98</guid></item>
    <item><guid>no title</guid></item>
    <item><title>No links at all</title><guid>https://example/details/1</guid></item>
  </channel></rss>`
  const results = parseTorznabFeed(xml, 'x')
  assert.equal(results.length, 1)
  assert.equal(results[0]?.title, '1234')
  assert.equal(results[0]?.infoHash, 'fedcba9876543210fedcba9876543210fedcba98')
})

test('a magnet with only a v2 hash is dropped: it cannot be played', () => {
  const item = (magnet: string): string => `<rss><channel><item><title>x</title><enclosure url="${magnet}"/></item></channel></rss>`
  assert.equal(parseTorznabFeed(item(`magnet:?xt=urn:btmh:1220${'cd'.repeat(32)}`), 'x').length, 0)
  assert.equal(parseTorznabFeed(item(`magnet:?dn=x&amp;xt=urn:btih:${'ab'.repeat(20)}`), 'x').length, 1)
})

test('malformed items and feeds parse to what can be read, never a crash', () => {
  assert.deepEqual(parseTorznabFeed('<rss><channel></channel></rss>', 'x'), [])
  assert.deepEqual(parseTorznabFeed('<rss><channel><item><title><b>x</b></title></item></channel></rss>', 'x'), [])
  assert.throws(() => parseTorznabFeed('', 'x'), /not a Torznab feed/)
})

test('caps: a feed, a Torznab error, an HTTP failure and a non-feed body', () => {
  assert.doesNotThrow(() => parseTorznabCaps('<caps><searching/></caps>'))
  assert.throws(() => parseTorznabCaps('<error code="100" description="Invalid API Key"/>', 400), /indexer error: Invalid API Key/)
  assert.throws(() => parseTorznabCaps('<caps><searching/></caps>', 500), /^SourceError: HTTP 500$/)
  assert.throws(() => parseTorznabCaps('<html>login</html>'), /not a Torznab feed/)
})

test('request: free-text t=search with limit, category and API key', async () => {
  const fetch = mockFetch(() => ({ body: fixture('bitmagnet.xml') }))
  const source = createTorznabSource({ name: 'bm', url: 'http://bitmagnet:3333/torznab/api', apiKey: 'k1' }, { fetch })
  await source.search('Big Buck Bunny S01', { cat: '5000', signal: AbortSignal.timeout(1000) })
  const { url } = fetch.calls[0]!
  assert.equal(url.pathname, '/torznab/api')
  assert.equal(url.searchParams.get('t'), 'search')
  assert.equal(url.searchParams.get('q'), 'Big Buck Bunny S01')
  assert.equal(url.searchParams.get('limit'), '100')
  assert.equal(url.searchParams.get('cat'), '5000')
  assert.equal(url.searchParams.get('apikey'), 'k1')
  assert.equal(url.searchParams.get('season'), null) // season/ep filters hide packs
})

test('errors: Torznab <error>, HTTP status, unreachable host, non-feed body', async () => {
  const cases: Array<[MockHandler, RegExp]> = [
    [() => ({ status: 400, body: '<?xml version="1.0"?><error code="100" description="Invalid API Key" />' }), /Invalid API Key/],
    [() => ({ status: 401, body: 'Unauthorized' }), /HTTP 401: check the API key/],
    [() => ({ status: 500, body: 'boom' }), /^HTTP 500$/],
    [() => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }, /can't reach jackett:9117 \(ECONNREFUSED\)/],
    [() => ({ body: '<html>login page</html>' }), /not a Torznab feed/],
  ]
  for (const [handler, message] of cases) {
    const source = createTorznabSource({ name: 'j', url: 'http://jackett:9117/api/v2.0/indexers/all/results/torznab/api' }, { fetch: mockFetch(handler) })
    await assert.rejects(source.search('x', { signal: AbortSignal.timeout(1000) }), err => err instanceof SourceError && message.test(err.message))
  }
})
