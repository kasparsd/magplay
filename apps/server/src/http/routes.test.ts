import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRouter } from '@magplay/http-kit'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { openDatabase } from '../db.ts'
import { createHistory } from '../services/history.ts'
import { createUsers } from '../services/users.ts'
import { HttpError } from './errors.ts'
import { apiRoutes } from './routes.ts'
import type { RouteDeps } from './routes.ts'

// The guard runs before the handler touches any service, so the services can be missing
const routes = apiRoutes({} as RouteDeps)
const writes = routes.filter(r => r.methods.split('|').some(method => method !== 'GET' && method !== 'HEAD'))
const call = (handler: (typeof routes)[number]['handler'], headers: IncomingMessage['headers']) => () =>
  handler({ req: { headers } as IncomingMessage, res: {} as ServerResponse, params: {}, query: new URLSearchParams() })

test('every API write refuses browser requests from pages on other sites', () => {
  assert.ok(writes.length >= 8, 'settings, test, clear-torrents, clear-hls, torrents, play, tab and session')
  for (const { methods, pattern, handler } of writes) {
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'http://evil.example', host: 'magplay:8080' }]) {
      assert.throws(call(handler, headers), (err: unknown) => err instanceof HttpError && err.status === 403, `${methods} ${pattern} ${JSON.stringify(headers)}`)
    }
  }
})

test('API writes from this site and from clients that aren’t browsers reach their handler', () => {
  for (const { methods, pattern, handler } of writes) {
    for (const headers of [{ 'sec-fetch-site': 'same-origin' }, { origin: 'http://magplay:8080', host: 'magplay:8080' }, {}]) {
      // Past the guard, the missing services fail with something other than the guard's 403
      try {
        const result = call(handler, headers)()
        if (result instanceof Promise) result.catch(() => {})
      } catch (err) {
        assert.ok(!(err instanceof HttpError && err.status === 403), `${methods} ${pattern}`)
      }
    }
  }
})

test('reads refuse cross-site browser requests unless the browser is navigating', () => {
  const reads = routes.filter(r => !writes.includes(r))
  assert.ok(reads.some(r => r.pattern === '/raw/:ih/:idx/:name?') && reads.some(r => r.pattern === '/api/torrents/:ih'))
  for (const { pattern, handler } of reads) {
    assert.throws(call(handler, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }), (err: unknown) => err instanceof HttpError && err.status === 403, pattern)
    for (const headers of [{ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }, { 'sec-fetch-site': 'same-origin' }, {}]) {
      try {
        const result = call(handler, headers)()
        if (result instanceof Promise) result.catch(() => {})
      } catch (err) {
        assert.ok(!(err instanceof HttpError && err.status === 403), pattern)
      }
    }
  }
})

test('writes refuse cross-site navigations too', () => {
  for (const { handler } of writes) {
    assert.throws(call(handler, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }), (err: unknown) => err instanceof HttpError && err.status === 403)
  }
})

test('tracks of an album keep their own positions and never become a film', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-routes-'))
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }) })
  const db = openDatabase(dir)
  const users = createUsers(db)
  const history = createHistory({ db })
  const ih = 'a'.repeat(40)
  let reads = 0
  const playable = [0, 1].map(idx => ({ idx, name: `0${idx + 1}.mp3`, season: null, episode: null, isAudio: true }))
  const engine = { recent: () => { reads++; return Promise.resolve([{ infoHash: ih, name: 'Album', lastUsed: 1, playable }]) } } as unknown as RouteDeps['engine']
  const put = apiRoutes({ engine, history, users } as RouteDeps).find(r => r.methods === 'PUT' && r.pattern === '/api/progress/:ih/:idx')!
  const save = (idx: number, position: number) => put.handler({
    req: Object.assign(Readable.from([JSON.stringify({ position, duration: 900, completed: false })]), { headers: { 'content-type': 'application/json' } }) as unknown as IncomingMessage,
    res: { writeHead: () => {}, end: () => {} } as unknown as ServerResponse,
    params: { ih, idx: String(idx) },
    query: new URLSearchParams(),
  })
  await save(0, 100)
  await save(1, 200)
  await save(0, 110)
  const user = users.list()[0]!.id
  assert.deepEqual(Object.values(history.progress(user, ih)).map(e => e.position), [110, 200])
  assert.deepEqual(history.resume(user), [])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM works').get()!.n, 0)
  assert.equal(reads, 2, 'a file known to be audio is not looked up again')
})

test('/art sends the picture with its own type, never one that can run script, or 404', async t => {
  const data = new Uint8Array([0xff, 0xd8, 0xff, 1])
  const play = { art: (_ih: string, idx: number) => Promise.resolve(idx === 0 ? { data, type: 'image/jpeg' } : null) } as unknown as RouteDeps['play']
  const match = createRouter(apiRoutes({ play } as RouteDeps))
  const server = http.createServer((req, res) => {
    const found = match('GET', req.url!)!
    // In the executor, as the same-origin guard throws rather than rejects
    new Promise(resolve => { resolve(found.handler({ req, res, params: found.params, query: new URLSearchParams() })) })
      .catch((err: unknown) => { res.writeHead((err as HttpError).status).end() })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/art/${'a'.repeat(40)}`
  const res = await fetch(`${url}/0`)
  assert.equal(res.headers.get('content-type'), 'image/jpeg')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('content-security-policy'), "sandbox; default-src 'none'")
  assert.equal(res.headers.get('cache-control'), 'private, max-age=3600, must-revalidate')
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), data)
  assert.equal((await fetch(`${url}/0`, { headers: { 'If-None-Match': res.headers.get('etag')! } })).status, 304)
  assert.equal((await fetch(`${url}/1`)).status, 404)
  assert.equal((await fetch(`${url}/0`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
})
