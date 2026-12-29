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
import type { Magdex } from './index.ts'
import { Store } from './store.ts'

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
    const magdex = await openMagdex({ dataDir, crawl: false, titles: true, titlesUrl: url })
    await until(magdex, titles => titles.matched === 1)
    assert.deepEqual((await magdex.status()).titles, { known: 1, matched: 1, error: null })
    assert.equal((await magdex.title('tt0133093', 5))?.releases.length, 1, `run ${run}`)
    await magdex.close()
  }
  assert.deepEqual(requests.sort(), Object.keys(FILES).sort())
})

test('an unreachable file is reported, and closing meanwhile is clean', async t => {
  const { url } = await serve(t, { ...FILES, '/title.akas.tsv.gz': undefined! })
  const magdex = await openMagdex({ dataDir: folder(t), crawl: false, titles: true, titlesUrl: url })
  await until(magdex, titles => titles.error !== null)
  assert.match((await magdex.status()).titles!.error!, /title\.akas\.tsv\.gz answered 503/)
  assert.equal(await magdex.hasTitles(), false)
  await magdex.close()

  const closing = await openMagdex({ dataDir: folder(t), crawl: false, titles: true, titlesUrl: url })
  await closing.close()
})
