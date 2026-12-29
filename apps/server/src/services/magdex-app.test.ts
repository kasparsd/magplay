// The built-in index inside the app. The real package runs with crawling off: no test may reach the internet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { importBitmagnet } from 'magdex'
import type { SearchResponse, StatusResponse } from '@magplay/api-contract'
import { createApp } from '../app.ts'
import { loadConfig } from '../config.ts'
import type { LoadMagdex } from './magdex.ts'

const hash = '0123456789abcdef0123456789abcdef01234567'
const offline: LoadMagdex = async () => {
  const { openMagdex } = await import('magdex')
  return { openMagdex: options => openMagdex({ ...options, crawl: false }) }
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
