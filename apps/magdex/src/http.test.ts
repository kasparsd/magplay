import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
// The one place magdex touches magplay: its Torznab client has to read these answers.
import { createTorznabSource } from '@magplay/indexers'
import { createServer } from './http.ts'
import type { Api } from './http.ts'
import type { Hash, SearchQuery, Swarm, Torrent } from 'magdex'

const now = (): number => Math.floor(Date.now() / 1000)

const hashOf = (n: number): Hash => `0${n}`.repeat(20)

const torrent = (n: number, name: string, swarm: Swarm | null, checked: number): Torrent =>
  ({ hash: hashOf(n), name, size: 1234, files: 2, category: 5040, swarm, added: 951_782_400, checked, contents: null, hashV2: null })

function fake () {
  const swarm = { seeders: 7, leechers: 3 }
  const state = {
    items: [
      torrent(1, 'Fresh & <new> ]]> "q" \'a\' \u0001\u0000 🎬', swarm, now()),
      torrent(2, 'Old one', swarm, now() - 24 * 3600 - 60),
      torrent(3, '\u0002', null, 0),
    ],
    fail: false,
    /** Set by a test to keep searches from finishing. */
    hold: false,
    held: [] as Array<() => void>,
    release () {
      state.hold = false
      state.held.splice(0).forEach(done => done())
    },
    queries: [] as SearchQuery[],
    refreshed: [] as Hash[][],
  }
  const check = () => {
    if (state.fail) throw new Error('secret path /data/index.db')
  }
  const api: Api = {
    async search (q) {
      state.queries.push(q)
      if (state.hold) await new Promise<void>(resolve => state.held.push(resolve))
      check()
      return { items: state.items, hasMore: true }
    },
    get: hash => new Promise(resolve => {
      check()
      resolve(state.items.find(t => t.hash === hash) ?? null)
    }),
    status: () => Promise.resolve({ torrents: state.items.length }),
    refresh (hashes) {
      state.refreshed.push(hashes)
    },
  }
  return Object.assign(state, { api })
}

async function start (t: TestContext, api: Api, options?: { searchWaitMs: number }) {
  const server = createServer(api, options)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const { port } = server.address() as AddressInfo
  const get = async (path: string, init?: RequestInit) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, init)
    return { status: res.status, headers: res.headers, body: await res.text() }
  }
  return { port, get }
}

/** Sends bytes as they are; fetch would normalise them. */
const raw = (port: number, request: string): Promise<string> => new Promise((resolve, reject) => {
  let answer = ''
  const socket = net.connect(port, '127.0.0.1', () => socket.write(request))
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => { answer += chunk })
  // The server resets a connection whose oversized request it didn't read to the end.
  socket.on('error', error => answer ? resolve(answer) : reject(error))
  socket.on('end', () => resolve(answer))
})

const rawGet = (port: number, path: string) => raw(port, `GET ${path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n`)

const until = async (done: () => boolean) => {
  while (!done()) await sleep(5)
}

test('caps, health and errors', async t => {
  const index = fake()
  const { get } = await start(t, index.api)
  const reply = await get('/torznab/api?t=caps')
  assert.equal(reply.status, 200)
  assert.equal(reply.headers.get('content-type'), 'application/xml')
  assert.ok(reply.body.includes('<subcat id="4050" name="PC/Games"/>'))
  assert.ok(reply.body.includes('<tv-search available="yes" supportedParams="q,season,ep"/>'))
  assert.ok(!reply.body.includes('imdbid'))
  assert.equal((await get('/torznab/api?t=CAPS')).body, reply.body)

  assert.ok((await get('/torznab/api?t=nope')).body.includes('<error code="202" description="No such function"/>'))
  assert.ok((await get('/torznab/api')).body.includes('<error code="200"'))

  const health = await get('/health')
  assert.deepEqual([health.status, health.body], [200, 'ok'])
  assert.equal(health.headers.get('cache-control'), 'no-store')
  assert.equal(health.headers.get('access-control-allow-origin'), null)

  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const refused = await get('/api/torrents', { method })
    assert.deepEqual([refused.status, refused.headers.get('allow')], [405, 'GET, HEAD'])
  }
  const head = await get('/health', { method: 'HEAD' })
  assert.deepEqual([head.status, head.body, head.headers.get('content-length')], [200, '', '2'])

  for (const path of ['/', '/nope', '/health/', '/api/torrents/', '/api/nope']) {
    const missing = await get(path)
    assert.equal(missing.status, 404, path)
    assert.equal(typeof (JSON.parse(missing.body) as { error: unknown }).error, 'string')
  }
  assert.equal(index.queries.length, 0)
})

test('feed', async t => {
  const index = fake()
  const { get } = await start(t, index.api)
  const reply = await get('/torznab/api?t=search&q=a%20b')
  assert.equal(reply.status, 200)
  assert.equal(reply.headers.get('content-type'), 'application/rss+xml; charset=utf-8')
  const { body } = reply
  assert.ok(body.includes('<title>Fresh &amp; &lt;new&gt; ]]&gt; &quot;q&quot; \'a\'  🎬</title>'), body)
  assert.ok(body.includes('<pubDate>Tue, 29 Feb 2000 00:00:00 +0000</pubDate>'))
  assert.ok(body.includes('dn=Old%20one&amp;xl=1234'))
  assert.ok(body.includes('name="category" value="5040"') && body.includes('name="category" value="5000"'))
  assert.ok(body.includes('name="peers" value="10"'))
  // Unknown swarm: no counts; a name with nothing printable falls back to the hash.
  const third = body.split('<item>')[3] ?? ''
  assert.ok(third.startsWith(`<title>${hashOf(3)}</title>`))
  assert.ok(!third.includes('seeders') && !third.includes('peers'))
  assert.ok(!['\u0000', '\u0001', '\u0002'].some(c => body.includes(c)))
  assert.ok(!body.includes('newznab:response'))
  await until(() => index.refreshed.length > 0)
  assert.deepEqual(index.refreshed, [[hashOf(2), hashOf(3)]])
  assert.deepEqual(index.queries.at(-1), { text: 'a b', categories: [], sort: 'seeders', limit: 100, offset: 0 })
})

test('torznab parameters', async t => {
  const index = fake()
  const { get } = await start(t, index.api)
  const query = async (path: string) => {
    await get(`/torznab/api?${path}`)
    const q = index.queries.at(-1)
    assert.ok(q)
    return q
  }

  let q = await query('t=search&limit=500&offset=7')
  assert.deepEqual([q.sort, q.limit, q.offset, q.categories], ['added', 100, 7, []])
  q = await query('t=search&limit=x&offset=-1&cat=2000,abc,9999')
  assert.deepEqual([q.limit, q.offset, q.categories], [100, 0, [2000]])
  q = await query('t=search&limit=0&offset=99999999&q=first&q=+last+')
  assert.deepEqual([q.limit, q.offset, q.text], [1, 1_000_000, 'last'])

  q = await query('t=tvsearch&q=show&season=1&ep=2')
  assert.deepEqual([q.text, q.categories], ['show S01E02', [5000]])
  q = await query('t=tv-search&q=show&season=1&cat=5040')
  assert.deepEqual([q.text, q.categories], ['show S01', [5040]])
  assert.equal((await query('t=tvsearch&q=show&season=2024&ep=1/2')).text, 'show 2024 01 02')
  assert.equal((await query('t=tvsearch&season=s3&ep=e4')).text, 'S03E04')
  assert.equal((await query('t=tvsearch&q=show&season=x&ep=1')).text, 'show')
  q = await query('t=movie&q=x&imdbid=tt1')
  assert.deepEqual([q.text, q.categories], ['x', [2000]])
  assert.deepEqual((await query('t=book')).categories, [7000, 3030])
  assert.deepEqual((await query('t=music-search&q=m')).categories, [3000])

  assert.equal((await query(`t=search&q=${'%C3%A9'.repeat(600)}`)).text, 'é'.repeat(500))
  assert.equal((await query(`t=search&q=${'%F0%9F%8E%AC'.repeat(600)}`)).text, '🎬'.repeat(500))

  const searched = index.queries.length
  for (const path of [
    't=movie&imdbid=tt0133093',
    't=movie&tmdbid=603',
    't=tvsearch&tvdbid=1&season=1&ep=2',
    't=tvsearch&imdbid=tt1&q=',
    't=search&cat=1000,2999',
    't=search&cat=abc',
  ]) {
    const reply = await get(`/torznab/api?${path}`)
    assert.equal(reply.status, 200)
    assert.ok(reply.body.includes('<channel>') && !reply.body.includes('<item>'), path)
  }
  assert.equal(index.queries.length, searched)
})

interface Body { items: Array<Record<string, unknown>>, hasMore: boolean, error?: string }

test('rest', async t => {
  const index = fake()
  const { get } = await start(t, index.api)
  const reply = await get('/api/torrents?q=x&cat=5000,2040&sort=added&limit=1000&offset=2')
  assert.equal(reply.status, 200)
  assert.equal(reply.headers.get('content-type'), 'application/json')
  assert.equal(reply.headers.get('access-control-allow-origin'), '*')
  assert.equal(reply.headers.get('cache-control'), 'no-store')
  const body = JSON.parse(reply.body) as Body
  const [first, second, third] = body.items
  assert.equal(body.hasMore, true)
  assert.equal(first?.name, index.items[0]?.name)
  assert.equal(first?.seeders, 7)
  assert.equal(first?.added, '2000-02-29T00:00:00Z')
  assert.deepEqual([third?.seeders, third?.leechers, third?.checked], [null, null, null])
  assert.equal(second?.infoHash, hashOf(2))
  assert.ok(String(second?.magnet).startsWith('magnet:?xt=urn:btih:0202'))
  assert.deepEqual(index.queries.at(-1), { text: 'x', categories: [5000, 2040], sort: 'added', limit: 100, offset: 2 })
  await until(() => index.refreshed.length > 0)
  assert.deepEqual(index.refreshed, [[hashOf(2), hashOf(3)]])

  for (const bad of ['sort=size', 'limit=x', 'offset=-1', 'cat=movies', 'cat=5000,', 'limit=99999999999999999999', 'cat=70000']) {
    const refused = await get(`/api/torrents?${bad}`)
    assert.equal(refused.status, 400, bad)
    assert.equal(typeof (JSON.parse(refused.body) as Body).error, 'string')
    assert.equal(refused.headers.get('access-control-allow-origin'), '*')
  }
  assert.deepEqual(JSON.parse((await get('/api/torrents?cat=1')).body), { items: [], hasMore: false })
  assert.deepEqual(JSON.parse((await get('/api/status')).body), { torrents: 3 })
})

test('one torrent', async t => {
  const index = fake()
  index.items.push({ ...torrent(4, 'Hex', null, now()), hash: 'ab'.repeat(20) })
  const { get } = await start(t, index.api)
  assert.equal((JSON.parse((await get(`/api/torrents/${hashOf(1)}`)).body) as Record<string, unknown>).infoHash, hashOf(1))
  assert.deepEqual(index.refreshed, [])
  await get(`/api/torrents/${hashOf(2)}`)
  await until(() => index.refreshed.length > 0)
  assert.deepEqual(index.refreshed, [[hashOf(2)]])

  assert.equal((await get(`/api/torrents/${'AB'.repeat(20)}`)).status, 200)
  assert.equal((await get(`/api/torrents/${'%61%62'.repeat(20)}`)).status, 200)
  assert.equal((await get(`/api/torrents/${hashOf(9)}`)).status, 404)
  assert.equal((await get('/api/torrents/zz')).status, 400)
})

test('hostile requests are answered, never with a 500', async t => {
  const index = fake()
  const { port, get } = await start(t, index.api)
  const status = async (path: string) => Number((await rawGet(port, path)).slice(9, 12))
  for (const [path, expected] of [
    ['/api/torrents/%', 400],
    ['/api/torrents/%ff%fe', 400],
    ['/api/torrents/..', 400],
    ['/api/torrents/../status', 404],
    ['/api/%74orrents', 404],
    ['//', 404],
    ['//[', 404],
    ['http://[', 404],
    ['*', 404],
    ['/torznab/api?t=search&q=%zz%ff%', 200],
    ['/torznab/api??t=caps', 200],
    ['/torznab/api?&=&==&%=%', 200],
    ['/api/torrents?q=%ed%a0%80', 200],
    [`/torznab/api?t=search&q=${'a'.repeat(15_000)}`, 200],
    [`/api/torrents?cat=${'1,'.repeat(7_000)}1`, 200],
    [`/api/torrents?q=${'a'.repeat(100_000)}`, 431],
  ] as const) {
    assert.equal(await status(path), expected, path.slice(0, 60))
  }
  assert.match(await raw(port, 'nonsense\r\n\r\n'), /^HTTP\/1\.1 400/)
  assert.equal((await get('/health')).status, 200)
})

test('index failures keep their details', async t => {
  const logged = t.mock.method(console, 'error', () => {})
  const index = fake()
  index.fail = true
  const { get } = await start(t, index.api)
  for (const path of ['/api/torrents', `/api/torrents/${hashOf(1)}`, '/torznab/api?t=search']) {
    const reply = await get(path)
    assert.equal(reply.status, 500, path)
    assert.ok(reply.body.includes('Internal error') && !reply.body.includes('secret'))
  }
  assert.equal(logged.mock.callCount(), 3)
})

test('too many searches', async t => {
  const index = fake()
  const { get } = await start(t, index.api, { searchWaitMs: 100 })
  index.hold = true
  const held = [1, 2, 3, 4].map(() => get('/api/torrents'))
  await until(() => index.queries.length === 4)
  for (const path of ['/api/torrents', '/torznab/api?t=search']) {
    const reply = await get(path)
    assert.equal(reply.status, 503)
    assert.equal(reply.headers.get('retry-after'), '5')
    assert.ok(reply.body.includes('Too many searches'))
  }
  assert.equal(index.queries.length, 4)
  index.release()
  for (const reply of await Promise.all(held)) assert.equal(reply.status, 200)
})

test('a waiting search runs when a slot frees, unless its client has gone', async t => {
  const index = fake()
  const { port, get } = await start(t, index.api)
  index.hold = true
  const held = [1, 2, 3, 4].map(() => get('/api/torrents'))
  await until(() => index.queries.length === 4)

  const gone = net.connect(port, '127.0.0.1')
  gone.write('GET /api/torrents?q=gone HTTP/1.1\r\nHost: test\r\n\r\n')
  await sleep(20)
  gone.destroy()
  await sleep(20)
  const next = get('/api/torrents?q=next')
  await sleep(20)
  assert.equal(index.queries.length, 4)

  index.release()
  assert.equal((await next).status, 200)
  await Promise.all(held)
  assert.deepEqual(index.queries.map(q => q.text), ['', '', '', '', 'next'])

  // Every slot was given back.
  index.hold = true
  const again = [1, 2, 3, 4].map(() => get('/api/torrents'))
  await until(() => index.queries.length === 9)
  index.release()
  await Promise.all(again)
})

test('magplay reads the results, caps and errors', async t => {
  const index = fake()
  const names = [
    'Fresh & <new> ]]> "q" \'a\' 🎬',
    '</title></item><error code="1"/>',
    '<![CDATA[x]]> &amp; &#38; &lt; %20',
    'a\u0000b\u001b\tc\nd\ud800e\uffff',
    '1917',
    ' \u0002 ',
  ]
  // A full page, so entity-heavy answers are covered too.
  index.items = Array.from({ length: 100 }, (_, i) => ({
    ...torrent(1, names[i % names.length] ?? '', { seeders: 7, leechers: 3 }, now()),
    hash: i.toString(16).padStart(40, '0'),
  }))
  const { port } = await start(t, index.api)
  const source = createTorznabSource({ name: 'magdex', url: `http://127.0.0.1:${port}/torznab/api` })
  const signal = AbortSignal.timeout(2000)
  await source.check({ signal })

  const results = await source.search('x', { signal })
  assert.equal(results.length, 100)
  assert.deepEqual(results.slice(0, names.length).map(r => r.title), [
    'Fresh & <new> ]]> "q" \'a\' 🎬',
    '</title></item><error code="1"/>',
    '<![CDATA[x]]> &amp; &#38; &lt; %20',
    'ab c de',
    '1917',
    index.items[5]?.hash,
  ])
  const [first] = results
  assert.deepEqual([first?.infoHash, first?.size, first?.seeders, first?.sources], [index.items[0]?.hash, 1234, 7, ['magdex']])
  assert.ok(first?.magnet?.startsWith(`magnet:?xt=urn:btih:${index.items[0]?.hash}&dn=Fresh%20%26`))

  t.mock.method(console, 'error', () => {})
  index.fail = true
  await assert.rejects(source.search('x', { signal }), { name: 'SourceError', message: 'indexer error: Internal error' })
})
