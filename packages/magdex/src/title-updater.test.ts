import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { openMagdex } from './index.ts'
import type { Magdex, MagdexOptions } from './index.ts'
import { Store } from './store.ts'
import { startTitleUpdater } from './title-updater.ts'

const FILES: Record<string, string> = {
  '/title.basics.tsv.gz': 'tconst\ttitleType\ntt0133093\tmovie\tThe Matrix\tThe Matrix\t0\t1999\t\\N\t136\tAction,Sci-Fi\n',
  '/title.ratings.tsv.gz': 'tconst\taverageRating\tnumVotes\ntt0133093\t8.7\t2300000\n',
  '/title.akas.tsv.gz': 'titleId\tordering\ntt0133093\t1\tMatrica\tLV\t\\N\t\\N\t\\N\t0\n',
}

async function serve (t: TestContext, files: Record<string, string>): Promise<{ url: string, requests: string[] }> {
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(req.url!)
    const file = files[req.url!]
    if (file === undefined) res.writeHead(503).end()
    else res.end(gzipSync(file))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, requests }
}

function folder (t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'magdex-titles-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new Store(path.join(dir, 'index.db'), 16)
  store.insert([{ hash: 'a'.repeat(40), name: 'Matrica.1999.1080p.BluRay.x264', size: 8e9, files: 1, category: 2000, swarm: null, added: 1, checked: 0, contents: null, hashV2: null }])
  store.close()
  return dir
}

/** Closed after the test too: an index left open by a failure keeps the process alive, which hides the failure. */
async function open (t: TestContext, options: MagdexOptions): Promise<Magdex> {
  const magdex = await openMagdex({ crawl: false, ...options })
  t.after(async () => await magdex.close())
  return magdex
}

async function until (magdex: Magdex, ready: (titles: NonNullable<Awaited<ReturnType<Magdex['status']>>['titles']>) => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (ready((await magdex.status()).titles!)) return
    await sleep(20)
  }
  assert.fail('timed out')
}

test('fetches titles once and matches what is there', async t => {
  const dataDir = folder(t)
  const { url, requests } = await serve(t, FILES)
  for (const run of [1, 2]) {
    const magdex = await open(t, { dataDir, titlesEveryDays: 30, titlesUrl: url })
    await until(magdex, titles => titles.matched === 1)
    assert.deepEqual((await magdex.status()).titles, { known: 1, matched: 1, error: null })
    for (let i = 0; i < 100 && magdex.activity().titles; i++) await sleep(10)
    assert.deepEqual(magdex.activity(), { crawler: null, titles: false })
    assert.equal((await magdex.title('tt0133093', 5))?.releases.length, 1, `run ${run}`)
    await magdex.close()
  }
  assert.deepEqual(requests.sort(), Object.keys(FILES).sort())
})

test('an unreachable file is reported, and closing meanwhile is clean', async t => {
  const { url } = await serve(t, { ...FILES, '/title.akas.tsv.gz': undefined! })
  const magdex = await open(t, { dataDir: folder(t), titlesEveryDays: 30, titlesUrl: url })
  await until(magdex, titles => titles.error !== null)
  assert.match((await magdex.status()).titles!.error!, /title\.akas\.tsv\.gz answered 503/)
  assert.equal(await magdex.hasTitles(), false)
  await magdex.close()

  const closing = await open(t, { dataDir: folder(t), titlesEveryDays: 30, titlesUrl: url })
  await closing.close()
})

test('stopped before it knows whether titles are due, it fetches nothing', async t => {
  const { url, requests } = await serve(t, FILES)
  const unexpected = (): Promise<never> => Promise.reject(new Error('the index is only asked for its state'))
  const updater = startTitleUpdater({
    titleState: () => Promise.resolve(null),
    addTitles: unexpected,
    titlesFetched: unexpected,
    linkTitles: unexpected,
    count: unexpected,
  }, url, () => 30)
  await updater.stop()
  assert.deepEqual(requests, [])
})

test('titles can be turned on, off and on again while it runs, and are not fetched again before their time', async t => {
  const { url, requests } = await serve(t, FILES)
  const magdex = await open(t, { dataDir: folder(t), titlesUrl: url })
  assert.equal((await magdex.status()).titles, null)
  magdex.setTitles(30)
  magdex.setTitles(0)
  magdex.setTitles(7)
  await until(magdex, titles => titles.matched === 1)
  assert.equal(await magdex.hasTitles(), true)
  assert.equal(requests.length, 3, 'only the last start fetches')
  magdex.setTitles(0)
  assert.equal((await magdex.status()).titles, null)
  assert.equal(await magdex.hasTitles(), true, 'the titles stay')
  magdex.setTitles(30)
  await until(magdex, titles => titles.matched === 1)
  assert.equal(requests.length, 3)
  await magdex.close()
})

test('a shorter time between fetches counts from the last one', async t => {
  const dataDir = folder(t)
  const store = new Store(path.join(dataDir, 'index.db'), 16)
  store.titlesFetched(Math.floor(Date.now() / 1000) - 10 * 24 * 60 * 60)
  store.close()
  const { url, requests } = await serve(t, FILES)
  for (const [days, fetched] of [[30, 0], [7, 3]] as const) {
    const magdex = await open(t, { dataDir, titlesEveryDays: days, titlesUrl: url })
    await until(magdex, titles => titles.matched === 1)
    await magdex.close()
    assert.equal(requests.length, fetched, `every ${days} days`)
  }
})
