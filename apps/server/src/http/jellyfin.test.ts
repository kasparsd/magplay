import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createRouter } from '@magplay/http-kit'
import { badges } from '@magplay/release-info'
import { createApp } from '../app.ts'
import { loadConfig } from '../config.ts'
import { toHttpError } from './errors.ts'
import { groupReleases, jellyfinRoutes } from './jellyfin.ts'
import type { JellyfinDeps } from './jellyfin.ts'
import { parseTitle } from '../services/works.ts'

async function start (t: { after: (fn: () => Promise<void>) => void }, env: Record<string, string>, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-jellyfin-'))): Promise<string> {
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
    search: { search: () => Promise.resolve({ results: [{ title: 'Sintel.2010', infoHash: ih, magnet: null, linkId: null, size: 10, format: {} }] }) },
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

const bencode = (value: unknown): Buffer => {
  if (typeof value === 'number') return Buffer.from(`i${value}e`)
  if (typeof value === 'string' || Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${Buffer.byteLength(value)}:`), Buffer.from(value)])
  if (Array.isArray(value)) return Buffer.concat([Buffer.from('l'), ...value.map(bencode), Buffer.from('e')])
  return Buffer.concat([Buffer.from('d'), ...Object.entries(value as object).flatMap(([k, v]) => [bencode(k), bencode(v)]), Buffer.from('e')])
}

/** Puts a torrent with its data in the cache, as if it had been downloaded. Returns its info hash. */
function cache (dir: string, name: string, files: Record<string, Buffer>): string {
  const data = Buffer.concat(Object.values(files))
  const pieces: Buffer[] = []
  for (let at = 0; at < data.length; at += 16384) pieces.push(createHash('sha1').update(data.subarray(at, at + 16384)).digest())
  const info = { files: Object.entries(files).map(([file, bytes]) => ({ length: bytes.length, path: file.split('/') })), name, 'piece length': 16384, pieces: Buffer.concat(pieces) }
  const ih = createHash('sha1').update(bencode(info)).digest('hex')
  const folder = path.join(dir, 'torrents', ih)
  for (const [file, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name, file)), { recursive: true })
    fs.writeFileSync(path.join(folder, name, file), bytes)
  }
  fs.writeFileSync(path.join(folder, 'meta.torrent'), bencode({ info }))
  return ih
}

/** 8-bit mono silence of any length. */
function wav (seconds: number): Buffer {
  const data = Buffer.alloc(seconds * 8000, 128)
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(8000, 24)
  header.writeUInt32LE(8000, 28)
  header.writeUInt16LE(1, 32)
  header.writeUInt16LE(8, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

const TAGGED = fs.readFileSync(new URL('../../../../packages/playback/test-fixtures/tagged.mp3', import.meta.url))
const JPEG = Buffer.from('\xff\xd8\xff\xe0 a cover', 'latin1')

interface Dto { Id: string, Name: string, Type: string, ImageTags: { Primary?: string }, UserData: { Played: boolean, PlayCount: number, IsFavorite: boolean, PlaybackPositionTicks: number }, [field: string]: unknown }

async function library (t: Parameters<typeof start>[0]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magplay-jellyfin-'))
  const noise = (text: string): Buffer => Buffer.from(text.repeat(200))
  const album = cache(dir, 'Test Band - Fixture Album (2024)', {
    'CD2/01 - Three.mp3': noise('three'),
    'CD1/02 - Song_Two.flac': noise('two'),
    'CD1/01 - Song One.mp3': TAGGED,
    'cover.jpg': JPEG,
  })
  const evil = cache(dir, 'Other - Disguised', { '01 - One.mp3': noise('one'), 'cover.jpg': Buffer.from('<html><script>alert(1)</script>') })
  const embedded = cache(dir, 'Other - Embedded', { '01 - One.mp3': TAGGED })
  const book = cache(dir, 'Author - Long Book', { 'Book.wav': wav(700) })
  const concert = cache(dir, 'Show 2020', { 'Show.2020.mp4': noise('video'), 'Soundtrack/Bonus.mp3': noise('bonus') })
  const origin = await start(t, {}, dir)
  const call = (url: string, body?: unknown, init: RequestInit = {}) => fetch(`${origin}${url}`, { ...(body !== undefined && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), ...init })
  const get = async <T = { Items: Dto[], TotalRecordCount: number }>(url: string, body?: unknown, init?: RequestInit): Promise<T> => {
    const res = await call(url, body, init)
    assert.equal(res.status, 200, url)
    return await res.json() as T
  }
  const music = (await get('/UserViews')).Items.find(v => v.Name === 'Music')!
  const albums = async () => (await get(`/Items?ParentId=${music.Id}&IncludeItemTypes=MusicAlbum&Recursive=true`)).Items
  const named = async (name: string) => (await albums()).find(a => a.Name === name)!
  const tracks = async (id: string) => (await get(`/Items?ParentId=${id}&SortBy=ParentIndexNumber,IndexNumber`)).Items
  const report = async (ItemId: string, seconds: number) => {
    assert.equal((await call('/Sessions/Playing/Stopped', { ItemId, PositionTicks: seconds * 10_000_000 })).status, 204)
  }
  return { album, evil, embedded, book, concert, music, call, get, albums, named, tracks, report }
}

test('cached audio is a Music view of albums with tracks in disc order, and never a film', async t => {
  const { music, get, albums, named, tracks } = await library(t)
  assert.equal(music.CollectionType, 'music')
  assert.deepEqual((await albums()).map(a => a.Name).sort(), ['Disguised', 'Embedded', 'Fixture Album', 'Long Book'])
  const album = await named('Fixture Album')
  assert.equal(album.Type, 'MusicAlbum')
  assert.equal(album.AlbumArtist, 'Test Band')
  assert.equal(album.ProductionYear, 2024)

  const list = await tracks(album.Id)
  assert.deepEqual(list.map(x => [x.Name, x.ParentIndexNumber, x.IndexNumber]), [['01 - Song One', 1, 1], ['02 - Song Two', 1, 2], ['01 - Three', 2, 1]])
  assert.deepEqual([list[0]!.Type, list[0]!.MediaType, list[0]!.Album, list[0]!.AlbumId, list[0]!.Artists], ['Audio', 'Audio', 'Fixture Album', album.Id, ['Test Band']])
  assert.equal(list[0]!.RunTimeTicks, undefined, 'nothing is read to list tracks')
  assert.deepEqual((await get(`/Items?AlbumIds=${album.Id}&IncludeItemTypes=Audio`)).Items.map(x => x.Id), list.map(x => x.Id))
  assert.deepEqual((await get(`/Items?Ids=${list[1]!.Id},${album.Id}`)).Items.map(x => x.Type), ['Audio', 'MusicAlbum'])
  assert.equal((await get(`/Items?ParentId=${music.Id}&IncludeItemTypes=Audio&Limit=2`)).TotalRecordCount, 6)

  const recentView = (await get('/UserViews')).Items.find(v => v.Name === 'Recent')!
  assert.deepEqual((await get(`/Items?ParentId=${recentView.Id}`)).Items.map(i => i.Name), ['Show'])
  assert.deepEqual((await get<Dto[]>('/Items/Latest')).map(i => i.Name), ['Show'])
  assert.equal((await get<Dto[]>(`/Items/Latest?ParentId=${music.Id}`)).length, 4)
  assert.deepEqual((await get(`/Items?ParentId=${music.Id}&IncludeItemTypes=Movie`)).Items, [])
  for (const url of ['/Artists', '/Artists/AlbumArtists', '/Genres', '/MusicGenres', `/Items/${album.Id}/InstantMix`]) assert.deepEqual((await get(url)).Items, [], url)
})

test('a track plays as the file it is, with ranges, HEAD and no conversion', async t => {
  const { call, get, named, tracks } = await library(t)
  const [mp3, flac] = await tracks((await named('Fixture Album')).Id)

  const info = await get<{ MediaSources: Array<{ Id: string, Container: string, SupportsTranscoding: boolean, Size: number, MediaStreams: Array<{ Type: string, Codec: string }> }> }>(`/Items/${mp3!.Id}/PlaybackInfo`, {})
  assert.equal(info.MediaSources[0]!.Id, mp3!.Id)
  assert.deepEqual([info.MediaSources[0]!.Container, info.MediaSources[0]!.SupportsTranscoding, info.MediaSources[0]!.Size], ['mp3', false, TAGGED.length])
  assert.deepEqual(info.MediaSources[0]!.MediaStreams.map(s => [s.Type, s.Codec]), [['Audio', 'mp3']])

  const part = await call(`/Audio/${mp3!.Id}/stream.mp3?static=true`, undefined, { headers: { Range: 'bytes=0-9' } })
  assert.equal(part.status, 206)
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), TAGGED.subarray(0, 10))
  const head = await call(`/Audio/${mp3!.Id}/stream?static=true`, undefined, { method: 'HEAD' })
  assert.deepEqual([head.status, head.headers.get('content-length'), head.headers.get('content-type')], [200, String(TAGGED.length), 'audio/mpeg'])

  const universal = (id: string, containers: string, method = 'GET') => call(`/Audio/${id}/universal?Container=${encodeURIComponent(containers)}&TranscodingContainer=ts`, undefined, { method })
  assert.equal((await universal(mp3!.Id, 'opus,webm|opus,mp3,aac,m4a|aac')).status, 200)
  assert.equal((await universal(mp3!.Id, 'mp3|mp3', 'HEAD')).status, 200)
  assert.equal((await universal(mp3!.Id, 'mp3|aac')).status, 415)
  assert.equal((await universal(flac!.Id, 'mp3,aac')).status, 415)
  assert.equal((await universal(flac!.Id, 'mp3,flac')).status, 200)
  assert.equal((await call(`/Audio/${mp3!.Id}/universal`)).status, 200)
  assert.equal((await call(`/Audio/${flac!.Id}/stream.mp3`)).status, 415)
  assert.equal((await call(`/Audio/${mp3!.Id}/main.m3u8`)).status, 404)
  assert.equal((await call(`/Audio/${'0'.repeat(32)}/stream`)).status, 404)
  assert.equal((await call(`/Audio/${mp3!.Id}/stream`, undefined, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
})

test('pictures come from the torrent and are sent only when the bytes are an image', async t => {
  const { call, get, named, tracks } = await library(t)
  const opened = async (name: string) => {
    const list = await tracks((await named(name)).Id)
    return { album: await named(name), track: list[0]! }
  }
  const { album, track } = await opened('Fixture Album')
  assert.ok(album.ImageTags.Primary)
  for (const id of [album.Id, track.Id]) {
    const res = await call(`/Items/${id}/Images/Primary?tag=x&fillWidth=300`)
    assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('x-content-type-options')], [200, 'image/jpeg', 'nosniff'])
    assert.match(res.headers.get('content-security-policy')!, /^sandbox/)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG)
  }
  assert.equal((await call(`/Items/${album.Id}/Images/Backdrop`)).status, 404)
  const disguised = await opened('Disguised')
  assert.equal((await call(`/Items/${disguised.album.Id}/Images/Primary`)).status, 404)

  const embedded = await opened('Embedded')
  assert.equal(embedded.album.ImageTags.Primary, undefined, 'not known before the track is read')
  await get(`/Items/${embedded.track.Id}/PlaybackInfo`)
  assert.ok((await named('Embedded')).ImageTags.Primary)
  const art = await call(`/Items/${embedded.track.Id}/Images/Primary`)
  assert.equal(art.status, 200)
  assert.match(art.headers.get('content-type')!, /^image\//)
})

test('reports, marks and favorites are kept per track and album, and long audio resumes', async t => {
  const { music, call, get, named, tracks, report } = await library(t)
  const album = await named('Fixture Album')
  const [one, two] = await tracks(album.Id)
  const data = async (id: string) => (await get<Dto>(`/Items/${id}`)).UserData

  // The tagged file is half a second long, so any saved position is its end
  await report(one!.Id, 5)
  assert.deepEqual([(await data(one!.Id)).Played, (await data(one!.Id)).PlayCount, (await data(two!.Id)).Played], [true, 1, false])

  const [book] = await tracks((await named('Long Book')).Id)
  await report(book!.Id, 300)
  assert.equal((await data(book!.Id)).PlaybackPositionTicks, 3_000_000_000)
  const resume = async (types: string) => (await get(`/UserItems/Resume${types}`)).Items.map(i => i.Name)
  assert.deepEqual(await resume('?MediaTypes=Audio'), ['Book'])
  assert.deepEqual(await resume('?MediaTypes=Video'), [])
  assert.deepEqual(await resume(''), [])

  assert.equal((await get<{ Played: boolean }>(`/UserPlayedItems/${two!.Id}`, {})).Played, true)
  assert.equal((await get<{ Played: boolean }>(`/UserPlayedItems/${two!.Id}`, undefined, { method: 'DELETE' })).Played, false)
  assert.equal((await get<{ IsFavorite: boolean }>(`/UserFavoriteItems/${album.Id}`, {})).IsFavorite, true)
  assert.equal((await call(`/UserFavoriteItems/${two!.Id}`, {})).status, 200)
  const favorites = async (query: string) => (await get(`/Items?Filters=IsFavorite&Recursive=true${query}`)).Items.map(i => i.Name)
  assert.deepEqual(await favorites(`&ParentId=${music.Id}`), ['Fixture Album'])
  assert.deepEqual(await favorites('&IncludeItemTypes=Audio'), ['02 - Song Two'])
  assert.deepEqual(await favorites(''), [], 'no album among the films')
  assert.deepEqual(await favorites('&IncludeItemTypes=Movie'), [])
})

test('a bonus track from a film’s torrent leaves the film where it was', async t => {
  const { concert, call, get, report } = await library(t)
  const [film] = await get<Dto[]>('/Items/Latest')
  await get(`/Items/${film!.Id}/PlaybackInfo`, {})
  await report(film!.Id, 100)
  const before = (await get<Dto>(`/Items/${film!.Id}`)).UserData
  assert.equal(before.PlaybackPositionTicks, 1_000_000_000)

  const term = encodeURIComponent(`magnet:?xt=urn:btih:${concert}&dn=Show+Soundtrack`)
  const [album] = (await get(`/Items?SearchTerm=${term}&IncludeItemTypes=MusicAlbum`)).Items
  const [bonus] = (await get(`/Items?ParentId=${album!.Id}`)).Items
  assert.equal(bonus!.Name, 'Bonus')
  assert.equal((await call(`/Audio/${bonus!.Id}/stream?static=true`)).status, 200)
  await report(bonus!.Id, 5)
  await get(`/UserPlayedItems/${bonus!.Id}`, {})
  assert.deepEqual((await get<Dto>(`/Items/${film!.Id}`)).UserData, before)
  assert.deepEqual((await get('/UserItems/Resume')).Items.map(i => i.Type), ['Movie'])
})

test('a music search asks for music and offers each release as one album', async t => {
  const asked: Array<string | null> = []
  const routes = jellyfinRoutes({
    engine: {},
    search: { search: (_q: string, cat: string | null) => { asked.push(cat); return Promise.resolve({ results: ['Band - Record a [FLAC]', 'Band - Record b [MP3]', 'Band.Live.2010.1080p.BluRay.FLAC.x264'].map((title, i) => ({ title, infoHash: String(i).repeat(40), magnet: null, linkId: null, size: 1, format: badges(title).format })).slice(0, cat ? 2 : 3) }) } },
    users: { userFor: () => null },
    history: {},
    play: {},
  } as unknown as JellyfinDeps)
  const match = createRouter(routes)
  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://localhost')
    const route = match(req.method!, pathname)!
    Promise.resolve().then(() => route.handler({ req, res, params: route.params, query: searchParams }))
      .catch((err: unknown) => { res.writeHead(toHttpError(err).status).end() })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const search = async (types: string) => (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/items?searchterm=band&includeitemtypes=${types}`)).json() as { Items: Dto[] }).Items
  assert.deepEqual((await search('MusicAlbum')).map(a => [a.Type, a.Name]), [['MusicAlbum', 'Record a'], ['MusicAlbum', 'Record b']])
  assert.equal((await search('Audio')).length, 2)
  assert.deepEqual((await search('Movie')).map(a => [a.Type, a.Name]), [['Movie', 'Band Live']], 'music is no film')
  assert.deepEqual(await search('Series'), [])
  assert.deepEqual(asked, ['3000', '3000', null])
})
