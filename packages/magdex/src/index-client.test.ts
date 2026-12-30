import { after, afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Worker } from 'node:worker_threads'
import { openIndex } from './index-client.ts'
import type { IndexClient } from './index-client.ts'
import type { SearchQuery, Torrent } from './types.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'magdex-client-'))
let files = 0
const fresh = (): string => path.join(dir, `db${files++}`)
const opened: IndexClient[] = []
let worker: Worker
process.on('worker', w => { worker = w })

async function open (file = fresh()): Promise<IndexClient> {
  const index = await openIndex(file, 16)
  opened.push(index)
  return index
}

afterEach(async () => { for (const index of opened.splice(0)) await index.close() })
after(() => rmSync(dir, { recursive: true, force: true }))

const torrent = (n: number): Torrent => ({
  hash: n.toString(16).padStart(40, '0'), name: `film ${n}`, size: 1, files: 1, category: 2000, swarm: null, added: n, checked: 0, contents: null, hashV2: null,
})
const all: SearchQuery = { text: 'film', categories: [], sort: 'added', limit: 100, offset: 0 }

test('concurrent calls get their own results', async () => {
  const index = await open()
  const torrents = [1, 2, 3].map(torrent)
  const [added, count, second, page, unknown] = await Promise.all([
    index.insert(torrents),
    index.count(),
    index.get(torrents[1]!.hash),
    index.search(all),
    index.unknown([torrent(4).hash, torrents[0]!.hash]),
  ])
  assert.deepEqual([added, count, second, page.items.length, unknown], [3, 3, torrents[1], 3, [torrent(4).hash]])
  await index.updateCounts([{ hash: torrents[0]!.hash, swarm: { seeders: 2, leechers: 1 } }])
  assert.deepEqual((await index.get(torrents[0]!.hash))?.swarm, { seeders: 2, leechers: 1 })
})

test('errors reject with their message and leave the worker usable', async () => {
  const index = await open()
  await assert.rejects(index.insert([{ ...torrent(1), name: null as unknown as string }]), /replace/)
  await assert.rejects(index.insert([{ ...torrent(1), name: (() => '') as unknown as string }]), /could not be cloned/)
  assert.equal(await index.count(), 0)
})

test('opening errors reject', async () => {
  await assert.rejects(openIndex(path.join(dir, 'missing', 'db'), 16), /unable to open/)
  const file = fresh()
  const db = new DatabaseSync(file)
  db.exec('PRAGMA user_version = 99')
  db.close()
  await assert.rejects(openIndex(file, 16), /newer version of magdex/)
})

test('a dead worker rejects pending and later calls', async () => {
  const index = await open()
  const pending = assert.rejects(index.insert([torrent(1)]), /exited with code/)
  await worker.terminate()
  await pending
  await assert.rejects(index.failed, /exited with code/)
  await assert.rejects(index.count(), /exited with code/)
  await index.close()
})

test('a clean close is never reported as a failure', async () => {
  let failures = 0
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let round = 0; round < 8; round++) {
      const index = await open(fresh())
      index.failed.catch(() => { failures++ })
      await index.close()
      // A busy thread gets the worker's last answer and its exit in one go
      for (const end = performance.now() + 3; performance.now() < end;);
    }
  }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(failures, 0)
})

test('close finishes queued work', async () => {
  const file = fresh()
  const index = await open(file)
  let failed = false
  index.failed.catch(() => { failed = true })
  const inserts = [1, 2, 3].map(n => index.insert([torrent(n)]))
  const closing = index.close()
  await assert.rejects(index.count(), /closed/)
  await Promise.all([closing, index.close()])
  assert.deepEqual(await Promise.all(inserts), [1, 1, 1])
  assert.equal(failed, false)
  assert.equal(await (await open(file)).count(), 3)
})

test('a bulk index lets its log grow past what is usual', async () => {
  const sizes = []
  for (const bulk of [false, true]) {
    const file = fresh()
    const index = await open(file)
    if (bulk) await index.bulk()
    for (let batch = 0; batch < 20; batch++) await index.insert(Array.from({ length: 100 }, (_, i) => ({ ...torrent(batch * 100 + i), name: randomBytes(750).toString('base64') })))
    sizes.push(statSync(`${file}-wal`).size)
  }
  assert.ok(sizes[1]! > 2 * sizes[0]!, `${sizes.join(' and ')} bytes`)
})
