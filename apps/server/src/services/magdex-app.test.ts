// The built-in index inside the app. The real package runs with crawling off: no test may reach the internet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { importBitmagnet } from 'magdex'
import type { ExploreFacets, ExploreResponse, LatestRelease, SearchResponse, StatusResponse, TitleResponse } from '@magplay/api-contract'
import { createApp } from '../app.ts'
import { loadConfig } from '../config.ts'
import type { LoadMagdex } from './magdex.ts'

const hash = '0123456789abcdef0123456789abcdef01234567'
const offline: LoadMagdex = async () => {
  const { openMagdex } = await import('magdex')
  return { openMagdex: async options => ({ ...await openMagdex({ ...options, crawl: false }), setTitles () {} }) }
}

test('turned on in Settings, the index is searched with no other source, and keeps its files when off', { timeout: 20_000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-magdex-'))
  const row = [hash, 1000, 1, 'movie', 5, 0, 1_700_000_000, 'Big Buck Bunny 2008 1080p'].join('\t')
  await importBitmagnet({ dataDir: path.join(dir, 'magdex') }, Readable.from([Buffer.from(`${row}\n`)]))
  let loads = 0
  const app = createApp({ config: loadConfig({ CACHE_DIR: dir, TORRENT_PORT: '0', DHT_ENABLED: 'off', LSD_ENABLED: 'off' }), loadMagdex: async () => { loads++; return await offline() } })
  const origin = `http://127.0.0.1:${await app.listen(0)}`
  t.after(async () => {
    await app.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  t.mock.method(console, 'log', () => {})
  const get = async <T>(url: string): Promise<T> => await (await fetch(origin + url)).json() as T
  const toggle = async (on: boolean): Promise<void> => {
    const res = await fetch(`${origin}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify({ 'magdex.enabled': on }) })
    assert.equal(res.status, 200)
  }
  const checks = async (): Promise<string[]> => (await get<StatusResponse>('/api/status')).checks.map(c => c.id)

  assert.ok((await checks()).includes('sources'))
  assert.ok(!(await checks()).includes('magdex'))
  assert.equal(loads, 0)

  await toggle(true)
  let status: StatusResponse['checks'][number] | undefined
  while (status?.level !== 'ok') status = (await get<StatusResponse>('/api/status')).checks.find(c => c.id === 'magdex')
  assert.equal(status.value, '1 torrent')
  assert.ok(!(await checks()).includes('sources'))
  const found = await get<SearchResponse>('/api/search?q=bunny&cat=2000')
  assert.deepEqual(found.results.map(r => [r.infoHash, r.title, r.seeders, r.sources]), [[hash, 'Big Buck Bunny 2008 1080p', 5, ['Built-in index']]])
  assert.deepEqual(found.sources.map(s => [s.name, s.ok]), [['Built-in index', true]])
  assert.deepEqual((await get<SearchResponse>('/api/search?q=bunny&cat=5000')).results, [])

  await toggle(false)
  assert.ok((await checks()).includes('sources'))
  assert.ok(!(await checks()).includes('magdex'))
  await fs.access(path.join(dir, 'magdex', 'index.db'))
})

test('Explore shows the films and series of the index', { timeout: 20_000 }, async t => {
  const files: Record<string, string> = {
    '/title.basics.tsv.gz': 'tconst\ttitleType\ntt1254207\tmovie\tBig Buck Bunny\tBig Buck Bunny\t0\t2008\t\\N\t10\tAnimation,Comedy\n',
    '/title.ratings.tsv.gz': 'tconst\taverageRating\tnumVotes\ntt1254207\t6.4\t9000\n',
    '/title.akas.tsv.gz': 'titleId\tordering\n',
  }
  const imdb = http.createServer((req, res) => { res.end(gzipSync(files[req.url!]!)) }).listen(0, '127.0.0.1')
  await once(imdb, 'listening')
  const titlesUrl = `http://127.0.0.1:${(imdb.address() as AddressInfo).port}/`
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-magdex-'))
  const rows = [
    [hash, 1e9, 1, 'movie', 5, 0, 1_700_000_000, 'Big.Buck.Bunny.2008.1080p.BluRay.x264.mkv'],
    ['b'.repeat(40), 1e8, 1, 'movie', 2, 0, 1_700_000_100, 'Big Buck Bunny (2008) 720p.mp4'],
    ['c'.repeat(40), 1e8, 1, 'music', 9, 0, 1_700_000_200, 'Some album FLAC'],
  ].map(row => row.join('\t') + '\n').join('')
  await importBitmagnet({ dataDir: path.join(dir, 'magdex') }, Readable.from([Buffer.from(rows)]))
  t.mock.method(console, 'log', () => {})
  const app = createApp({
    config: loadConfig({ CACHE_DIR: dir, TORRENT_PORT: '0', DHT_ENABLED: 'off', LSD_ENABLED: 'off', MAGDEX_ENABLED: 'true' }),
    loadMagdex: async () => { const { openMagdex } = await import('magdex'); return { openMagdex: options => openMagdex({ ...options, crawl: false, titlesUrl }) } },
  })
  const origin = `http://127.0.0.1:${await app.listen(0)}`
  t.after(async () => {
    await app.close()
    imdb.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  const get = async <T>(url: string): Promise<T> => {
    const res = await fetch(origin + url)
    assert.equal(res.status, 200, url)
    return await res.json() as T
  }
  for (let ready = false; !ready; await sleep(50)) ready = (await fetch(`${origin}/api/explore`)).ok

  const { titles: [tile] } = await get<ExploreResponse>('/api/explore?genre=Comedy&year=2008&res=V1080p')
  assert.deepEqual([tile?.source, tile?.id, tile?.title, tile?.rating, tile?.seeders, tile?.playable], ['imdb', 'tt1254207', 'Big Buck Bunny', 6.4, 5, true])
  assert.deepEqual((await get<ExploreResponse>('/api/explore?genre=War')).titles, [])
  assert.deepEqual(await get<ExploreFacets>('/api/explore/facets'), {
    genres: [{ value: 'Animation', label: 'Animation', count: 1 }, { value: 'Comedy', label: 'Comedy', count: 1 }],
    years: [{ value: 2008, count: 1 }],
    resolutions: [{ value: 'V1080p', count: 1 }, { value: 'V720p', count: 1 }],
  })
  const title = await get<TitleResponse>('/api/title/movie/imdb/tt1254207')
  assert.deepEqual([title.releases.map(r => r.seeders), title.truncated, title.links[0]?.url], [[5, 2], false, 'https://www.imdb.com/title/tt1254207/'])
  assert.deepEqual((await get<LatestRelease[]>('/api/explore/latest?type=movie')).map(r => r.title?.title), ['Big Buck Bunny', 'Big Buck Bunny'])
  assert.deepEqual((await get<LatestRelease[]>('/api/explore/latest?type=music')).map(r => [r.name, r.title]), [['Some album FLAC', null]])
  assert.equal((await fetch(`${origin}/api/title/movie/imdb/tt9999999`)).status, 404)

  const save = async (values: Record<string, unknown>): Promise<void> => {
    const res = await fetch(`${origin}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify(values) })
    assert.equal(res.status, 200)
  }
  await save({ 'magdex.titles': false })
  const off = await fetch(`${origin}/api/explore`)
  assert.equal(off.status, 404)
  assert.match(await off.text(), /films and series from IMDb/)
  await save({ 'magdex.titles': true, 'magdex.titlesEveryDays': 7 })
  assert.equal((await get<ExploreResponse>('/api/explore')).titles.length, 1)
})

test('the server does not load the package while the index is off', async () => {
  const hook = `import { registerHooks } from 'node:module'
    registerHooks({ resolve (specifier, context, next) { if (specifier === 'magdex') throw new Error('magdex was imported'); return next(specifier, context) } })`
  const app = new URL('../app.ts', import.meta.url).href
  const config = new URL('../config.ts', import.meta.url).href
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-magdex-'))
  const script = `const { createApp } = await import(${JSON.stringify(app)})
    const { loadConfig } = await import(${JSON.stringify(config)})
    const app = createApp({ config: loadConfig({ CACHE_DIR: ${JSON.stringify(dir)}, TORRENT_PORT: '0', DHT_ENABLED: 'off', LSD_ENABLED: 'off', LOG_LEVEL: 'silent' }) })
    const port = await app.listen(0)
    await (await fetch('http://127.0.0.1:' + port + '/api/status')).json()
    await app.close()`
  try {
    await promisify(execFile)(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(hook)}`, '--input-type=module', '-e', script])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
