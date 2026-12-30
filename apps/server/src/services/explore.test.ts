import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import { createExplore } from './explore.ts'
import { createMagdexBrowser } from './magdex-browser.ts'

async function serve (t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener).listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const bitmagnet: RequestListener = (req, res) => {
  req.resume()
  res.end(JSON.stringify({ data: { __typename: 'Query', torrentContent: { search: { items: [], hasNextPage: false } } } }))
}
/** Another indexer at BitMagnet's Torznab path, such as magdex-server. */
const other: RequestListener = (req, res) => { req.resume(); res.writeHead(404).end('{"error":"Not found"}') }
const movies = new URLSearchParams()

test('Explore uses the source that is BitMagnet, not another one at the same path', async t => {
  const urls = [await serve(t, other), await serve(t, bitmagnet)]
  const explore = createExplore({ urls: () => urls, timeoutMs: () => 5000 })
  assert.deepEqual(await explore.browse(explore.params(movies)), { titles: [], hasMore: false })
})

test('an indexer that never answers does not hold up BitMagnet, and is a timeout on its own', async t => {
  const silent = await serve(t, () => {})
  const urls = [silent, await serve(t, bitmagnet)]
  const explore = createExplore({ urls: () => urls, timeoutMs: () => 5000 })
  const started = performance.now()
  await explore.browse(explore.params(movies))
  assert.ok(performance.now() - started < 2500)
  const alone = createExplore({ urls: () => [silent], timeoutMs: () => 50 })
  await assert.rejects(alone.browse(alone.params(movies)), { name: 'SearchTimeout' })
})

test('Explore says what it needs when no source is BitMagnet', async t => {
  const urls = [await serve(t, other)]
  const explore = createExplore({ urls: () => urls, timeoutMs: () => 5000 })
  await assert.rejects(explore.browse(explore.params(movies)), { status: 404, message: /needs the built-in index/ })
  const none = createExplore({ urls: () => [], timeoutMs: () => 5000 })
  assert.throws(() => none.params(movies), { status: 404 })
})

test('a BitMagnet that is down is an error, and is found once it answers', async t => {
  let down = true
  const urls = [await serve(t, other), await serve(t, (req, res) => {
    if (down) { req.resume(); res.writeHead(503).end() } else bitmagnet(req, res)
  })]
  const explore = createExplore({ urls: () => urls, timeoutMs: () => 5000 })
  await assert.rejects(explore.browse(explore.params(movies)), /HTTP 503/)
  down = false
  assert.deepEqual(await explore.browse(explore.params(movies)), { titles: [], hasMore: false })
})

test('the built-in index goes before BitMagnet while it is on', async t => {
  let on = true
  const tile = { type: 'movie', source: 'imdb', id: 'tt0000001', title: 'Own', year: null, rating: null, runtime: null, overview: null, genres: [], links: [], seeders: 1, playable: true, best: 'a'.repeat(40) }
  const own = createMagdexBrowser(() => { throw new Error('not asked') })
  const urls = [await serve(t, bitmagnet)]
  const explore = createExplore({ builtIn: () => on ? { ...own, browse: () => Promise.resolve({ titles: [tile], hasMore: false }) } : null, urls: () => urls, timeoutMs: () => 5000 })
  assert.equal((await explore.browse(explore.params(movies))).titles[0]?.title, 'Own')
  on = false
  explore.rebuild()
  assert.deepEqual(await explore.browse(explore.params(movies)), { titles: [], hasMore: false })
})

test('a request that fails after a rebuild leaves the newer cached answer alone', async () => {
  const answer = { titles: [], hasMore: false }
  let fail = (_err: Error): void => {}
  const first = new Promise<typeof answer>((_resolve, reject) => { fail = reject })
  let started = (): void => {}
  const asked = new Promise<void>(resolve => { started = resolve })
  let calls = 0
  const own = createMagdexBrowser(() => { throw new Error('not asked') })
  const explore = createExplore({
    urls: () => ['http://bitmagnet'],
    timeoutMs: () => 5000,
    createBrowser: () => ({
      ...own,
      check: () => Promise.resolve(),
      browse: () => {
        if (++calls > 1) return Promise.resolve(answer)
        started()
        return first
      }
    })
  })
  const failing = assert.rejects(explore.browse(explore.params(movies)), /went away/)
  await asked
  explore.rebuild()
  await explore.browse(explore.params(movies))
  fail(new Error('went away'))
  await failing
  await explore.browse(explore.params(movies))
  assert.equal(calls, 2)
})
