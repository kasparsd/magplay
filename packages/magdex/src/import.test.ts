import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { importFiles, importTsv } from './import.ts'
import { Store } from './store.ts'

const chunks = (data: Buffer, size: number): AsyncIterable<Buffer> =>
  Readable.from(Array.from({ length: Math.ceil(data.length / size) }, (_, i) => data.subarray(i * size, (i + 1) * size)))

async function withStore (run: (store: Store) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'magdex-import-'))
  const store = new Store(path.join(dir, 'db'), 16)
  try {
    await run(store)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

const hash = '44c2f6358e9d85d8930954032ea6764058fe597b'
const other = 'e7c673b21188f58977d09a04e297e5e3d59397b3'
const refine = (category: number): number => category === 5000 ? 5040 : category

test('imports COPY rows', async () => {
  const tsv = Buffer.from([
    `${hash.toUpperCase()}\t5\t2\ttv_show\t3\t4\t100\ta\\tb\\\\n\\nc`,
    'garbage',
    '',
    `${hash}\t5\t2\t\t-1\t-1\t100\tdup`,
    `${hash}\t-5\t2\t\t-1\t-1\t100\tnegative size`,
    `${hash}\t5\t4294967296\t\t-1\t-1\t100\ttoo many files`,
    `${hash}\t5\t2\t\t-1\t-1\t100\textra\tfield`,
    `${hash.slice(1)}\t5\t2\t\t-1\t-1\t100\tshort hash`,
    `${other}\t9\t0\t\t-1\t-1\t101\tlast Zoë фильм 🎬\\`,
  ].join('\n'))
  // Chunks of one byte split every line and every UTF-8 sequence.
  for (const size of [1, 7, tsv.length]) {
    await withStore(async store => {
      assert.deepEqual(await importTsv(store, chunks(tsv, size), refine), { read: 9, added: 2, malformed: 6 })
      const first = store.get(hash)
      assert.deepEqual(first, { hash, name: 'a\tb\\n\nc', size: 5, files: 2, category: 5040, swarm: { seeders: 3, leechers: 4 }, added: 100, checked: 0, contents: null, hashV2: null })
      const last = store.get(other)
      assert.deepEqual([last?.name, last?.category, last?.swarm], ['last Zoë фильм 🎬\\', 8000, null])
      assert.deepEqual(store.search({ text: '', categories: [5040], sort: 'seeders', limit: 10, offset: 0 }).items, [first])
    })
  }
})

test('imports empty input and a trailing newline', async () => {
  await withStore(async store => {
    assert.deepEqual(await importTsv(store, chunks(Buffer.alloc(0), 1), refine), { read: 0, added: 0, malformed: 0 })
    const tsv = Buffer.from(`${hash}\t5\t2\tmovie\t-1\t-1\t100\tfilm\n`)
    assert.deepEqual(await importTsv(store, chunks(tsv, 3), refine), { read: 1, added: 1, malformed: 0 })
  })
})

test('imports file names in any order of rows', async () => {
  const rows = Buffer.from([
    `${hash}\t5\t2\t\t-1\t-1\t100\tfirst`,
    `${other}\t9\t0\t\t-1\t-1\t101\tsingle.mkv`,
  ].join('\n'))
  const files = Buffer.from([
    `${hash}\t3\tdir/Zoë\\tone.mkv`,
    `${other}\t9\tsingle.mkv`,
    'garbage',
    `${hash}\t-1\tnegative.mkv`,
    `${hash.toUpperCase()}\t2\ttwo.mkv`,
    '',
  ].join('\n'))
  for (const size of [1, files.length]) {
    await withStore(async store => {
      await importTsv(store, chunks(rows, rows.length), refine)
      assert.deepEqual(store.get(other)?.contents, { videos: 1, largestVideo: 9, subtitles: false, programs: false })
      assert.deepEqual(await importFiles(store, chunks(files, size), () => false), { read: 5, torrents: 1, malformed: 2 })
      assert.deepEqual(store.get(hash)?.contents, { videos: 2, largestVideo: 3, subtitles: false, programs: false })
      for (const text of ['zoe one', 'first two']) {
        assert.deepEqual(store.search({ text, categories: [], sort: 'seeders', limit: 10, offset: 0 }).items.map(t => t.hash), [hash], text)
      }
    })
  }
})
