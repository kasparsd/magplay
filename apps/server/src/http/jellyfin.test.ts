import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createRouter } from '@magplay/http-kit'
import { createApp } from '../app.ts'
import { loadConfig } from '../config.ts'
import { toHttpError } from './errors.ts'
import { groupReleases, jellyfinRoutes } from './jellyfin.ts'
import type { JellyfinDeps } from './jellyfin.ts'
import { parseTitle } from '../services/works.ts'

async function start (t: { after: (fn: () => Promise<void>) => void }, env: Record<string, string>): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-jellyfin-'))
  const app = createApp({ config: loadConfig({ CACHE_DIR: dir, TORRENT_PORT: '0', DHT_ENABLED: 'false', LSD_ENABLED: 'false', MAGDEX_ENABLED: 'false', LOG_LEVEL: 'silent', ...env }) })
  t.after(async () => {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return `http://127.0.0.1:${await app.listen(0)}`
}

test('release names give the title and year', () => {
  assert.deepEqual(parseTitle('Big.Buck.Bunny.2008.1080p.x264'), { name: 'Big Buck Bunny', year: 2008 })
  assert.deepEqual(parseTitle('Sintel (2010) [720p]'), { name: 'Sintel', year: 2010 })
  assert.deepEqual(parseTitle('Sintel'), { name: 'Sintel', year: null })
})

test('releases of one film are versions of one item', () => {
  const release = (title: string, infoHash: string): Parameters<typeof groupReleases>[0][number] => ({ title, infoHash, magnet: null, linkId: null, size: 1 }) as Parameters<typeof groupReleases>[0][number]
  const items = groupReleases([release('Sintel 2010 1080p', 'a'.repeat(40)), release('Sintel.2010.720p', 'b'.repeat(40))])
  assert.equal(items.length, 1)
  assert.equal(items[0]!.releases.length, 2)
  assert.match(items[0]!.id, /^[0-9a-f]{32}$/)
})

test('an app can sign in and search for a magnet link, in any case of path and query', async t => {
  const origin = await start(t, { JELLYFIN_ENABLED: 'true' })
  const info = await (await fetch(`${origin}/System/Info/Public`)).json() as { ProductName: string }
  assert.equal(info.ProductName, 'Jellyfin Server')
  const signIn = await (await fetch(`${origin}/Users/AuthenticateByName`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: 'MagPlay', Pw: 'ignored' }) })).json() as { AccessToken: string }
  assert.ok(signIn.AccessToken)
  const term = encodeURIComponent(`magnet:?xt=urn:btih:${'c'.repeat(40)}&dn=Sintel.2010.1080p`)
  const { Items: [item] } = await (await fetch(`${origin}/Items?SearchTerm=${term}&IncludeItemTypes=Movie`)).json() as { Items: Array<{ Id: string, Name: string }> }
  assert.equal(item!.Name, 'Sintel')
  const others = await (await fetch(`${origin}/Items?SearchTerm=${term}&ExcludeItemTypes=Movie&ExcludeItemTypes=Episode`)).json() as { Items: unknown[] }
  assert.deepEqual(others.Items, [])
  const detail = await (await fetch(`${origin}/Users/anyone/Items/${item!.Id}`)).json() as { MediaSources: unknown[] }
  assert.equal(detail.MediaSources.length, 1)
})

test('the Jellyfin API can be turned off and refuses pages on other sites', async t => {
  const off = await start(t, { JELLYFIN_ENABLED: 'false' })
  assert.equal((await fetch(`${off}/System/Info/Public`)).status, 404)
  const on = await start(t, {})
  assert.equal((await fetch(`${on}/System/Info/Public`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
})

test('each user signs in by name and keeps their own favorites and display preferences', async t => {
  const origin = await start(t, {})
  const call = (url: string, token?: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => fetch(`${origin}${url}`, {
    method,
    headers: { ...(token && { Authorization: `MediaBrowser Client="test", DeviceId="${token.slice(0, 8)}", Token="${token}"` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  const answer = async <T>(...args: Parameters<typeof call>) => (await call(...args)).json() as Promise<T>
  const signIn = (Username: string) => call('/Users/AuthenticateByName', undefined, { Username, Pw: '' })
  assert.equal((await signIn('nobody')).status, 401)
  await call('/api/users', undefined, { name: 'Two' })
  const [one, two] = await Promise.all(['magplay', 'two'].map(async name => (await (await signIn(name)).json() as { AccessToken: string }).AccessToken))
  assert.deepEqual((await answer<Array<{ Name: string }>>('/Users/Public')).map(u => u.Name), ['magplay', 'Two'])
  assert.equal((await answer<{ Name: string }>('/Users/Me', two)).Name, 'Two')
  assert.equal((await call('/Users/Me')).status, 401, 'two users: a request must say which')

  const search = `/Items?SearchTerm=${encodeURIComponent(`magnet:?xt=urn:btih:${'c'.repeat(40)}&dn=Sintel.2010`)}&IncludeItemTypes=Movie`
  const { Items: [item] } = await answer<{ Items: Array<{ Id: string }> }>(search, one)
  assert.equal((await answer<{ IsFavorite: boolean }>(`/UserFavoriteItems/${item!.Id}`, one, {})).IsFavorite, true)
  assert.equal((await answer<{ Played: boolean }>(`/UserPlayedItems/${item!.Id}`, one, {})).Played, true)
  const favorites = async (token: string) => (await answer<{ Items: Array<{ Name: string }> }>('/Items?Filters=IsFavorite&Recursive=true', token)).Items.map(i => i.Name)
  assert.deepEqual(await favorites(one!), ['Sintel'])
  assert.deepEqual(await favorites(two!), [])

  const preferences = '/DisplayPreferences/usersettings?client=emby'
  assert.equal((await call(preferences, one, { SortBy: 'DateCreated', CustomPrefs: { a: 'b' } })).status, 204)
  assert.equal((await answer<{ SortBy: string }>(preferences, one)).SortBy, 'DateCreated')
  assert.equal((await answer<{ SortBy: string }>(preferences, two)).SortBy, 'SortName')
})

test('the ranges an app asks for while playing look the torrent up once', async t => {
  const bytes = Buffer.from('0123456789')
  const ih = 'd'.repeat(40)
  let lookups = 0
  let seen = 0
  const engine = {
    info: () => { lookups++; return Promise.resolve({ infoHash: ih, name: 'Sintel.2010', files: [{ idx: 0, name: 'sintel.mp4', size: bytes.length, isVideo: true }] }) },
    file: () => Promise.resolve({ length: bytes.length, type: 'video/mp4', name: 'sintel.mp4', read: (start: number, end: number) => Readable.from([bytes.subarray(start, end + 1)]) }),
    openStream: () => () => {},
  }
  const routes = jellyfinRoutes({
    engine,
    search: { search: () => Promise.resolve({ results: [{ title: 'Sintel.2010', infoHash: ih, magnet: null, linkId: null, size: 10 }] }) },
    users: { userFor: () => null },
    history: { see: () => { seen++ } },
    play: {},
  } as unknown as JellyfinDeps)
  const match = createRouter(routes)
  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://localhost')
    const route = match(req.method!, pathname)!
    Promise.resolve()
      .then(() => route.handler({ req, res, params: route.params, query: searchParams }))
      .catch((err: unknown) => { res.writeHead(toHttpError(err).status).end() })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const { Items: [item] } = await (await fetch(`${origin}/items?searchterm=sintel`)).json() as { Items: Array<{ Id: string }> }
  for (const [start, end] of [[0, 3], [4, 7], [8, 9]] as const) {
    const res = await fetch(`${origin}/videos/${item!.Id}/stream.mp4`, { headers: { Range: `bytes=${start}-${end}` } })
    assert.equal(res.status, 206)
    assert.equal(await res.text(), bytes.subarray(start, end + 1).toString())
  }
  assert.deepEqual({ lookups, seen }, { lookups: 1, seen: 1 })
  assert.equal((await fetch(`${origin}/videos/${'0'.repeat(32)}/stream`)).status, 404)
})
