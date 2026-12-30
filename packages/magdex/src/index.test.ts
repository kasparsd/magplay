import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fakeNode, fakePeer, sampleInfo, sha1 } from './crawler-test-helpers.ts'
import { openMagdex } from './index.ts'
import type { Magdex, MagdexOptions } from './index.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'magdex-'))
after(() => rmSync(dir, { recursive: true, force: true }))
let folders = 0
const fresh = (): string => path.join(dir, String(folders++))

async function until (condition: () => boolean, message: string): Promise<void> {
  for (const end = performance.now() + 5000; !condition(); await sleep(5)) assert.ok(performance.now() < end, message)
}

/** Opens an index that crawls a fake node, which lists these torrents. */
async function crawl (t: TestContext, options: MagdexOptions, infos: Buffer[]): Promise<Magdex> {
  const peer = await fakePeer(t, 'good', infos)
  const node = await fakeNode(t, { samples: infos.map(sha1), peerPort: peer.port })
  const magdex = await openMagdex(options, { bootstrap: [node.address], loopback: true, queryMs: 300, retryMs: 100, hostRest: 0, perHost: 1000, recountMs: 20 })
  t.after(async () => await magdex.close())
  return magdex
}

const samples = (count: number): Buffer[] => Array.from({ length: count }, (_, i) => sampleInfo(`Sample ${i}`))

test('what was found and not yet saved is in the index after a close', async t => {
  const dataDir = fresh()
  const magdex = await crawl(t, { dataDir, connections: 600, bulk: true }, samples(20))
  // More are still being fetched and counted
  await until(() => magdex.activity().crawler!.fetched >= 10, 'nothing found')
  assert.equal(magdex.activity().crawler!.added, 0)
  assert.equal((await magdex.status()).torrents, 0)
  await magdex.close()
  const { added, fetched } = magdex.activity().crawler!
  assert.ok(added > 0 && added <= fetched, `${added} added of ${fetched}`)
  const again = await openMagdex({ dataDir, crawl: false })
  assert.equal((await again.status()).torrents, added)
  assert.equal((await again.search({ text: 'sample', categories: [], sort: 'added', limit: 100, offset: 0 })).items.length, added)
  await again.close()
})

test('added leaves out the torrents that the index has', async t => {
  const dataDir = fresh()
  const infos = samples(3)
  for (const expected of [2, 1]) {
    const magdex = await crawl(t, { dataDir, saveIntervalS: 0.01 }, infos.slice(0, expected === 2 ? 2 : 3))
    await until(() => magdex.activity().crawler!.added === expected, 'not added')
    await magdex.close()
    assert.equal(magdex.activity().crawler!.added, expected)
  }
})

test('bulk counts nothing again, saves at the interval it is given', async t => {
  const dataDir = fresh()
  const infos = samples(2)
  const bulk = await crawl(t, { dataDir, bulk: true, saveIntervalS: 0.01 }, infos)
  await until(() => bulk.activity().crawler!.added === 2, 'not saved')
  await bulk.close()
  // They look old, so that a usual crawl counts one of them again
  const db = new DatabaseSync(path.join(dataDir, 'index.db'))
  db.exec('UPDATE torrents SET checked = 0')
  db.close()
  for (const [isBulk, expected] of [[true, 0], [false, 1]] as const) {
    const magdex = await crawl(t, { dataDir, bulk: isBulk }, infos)
    await until(() => magdex.activity().crawler!.seenAgain === 2, 'not listed')
    if (expected) await until(() => magdex.activity().crawler!.recounted === expected, 'not counted again')
    else await sleep(200)
    assert.equal(magdex.activity().crawler!.recounted, expected)
    await magdex.close()
  }
})
