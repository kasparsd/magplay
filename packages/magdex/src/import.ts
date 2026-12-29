// Fills the index from a BitMagnet export: tab-separated rows in the Postgres `COPY` text format.
//
// Columns: info hash (hex), size, file count, content type (empty when unknown), seeders (-1 when unknown),
// leechers, added (Unix seconds), name.
//
// "Newest first" is the order of insertion, so the export must be sorted by the date added, oldest first
// (`COPY (SELECT ... ORDER BY created_at) TO STDOUT`). Sorting here would not fit in a NAS's memory.
import { groupOf } from './classify.ts'
import type { Store } from './store.ts'
import { contentsOf } from './text.ts'
import type { NewTorrent, TorrentFile } from './types.ts'

const BATCH = 5000
const FILE_ROWS = 50_000
const HASH = /^[0-9a-fA-F]{40}$/
const UNSIGNED = /^\+?\d+$/
const SIGNED = /^[+-]?\d+$/
const CATEGORIES = new Map([
  ['movie', 2000],
  ['tv_show', 5000],
  ['music', 3000],
  ['audiobook', 3030],
  ['software', 4000],
  ['game', 4050],
  ['ebook', 7020],
  ['comic', 7030],
  ['xxx', 6000],
])
const ESCAPES: Record<string, string> = { '': '\\', t: '\t', n: '\n', r: '\r', b: '\b', f: '\f', v: '\v' }

function number (field: string, pattern: RegExp, max: number): number | null {
  if (!pattern.test(field)) return null
  const value = Number(field)
  return Math.abs(value) < max ? value : null
}

const unescape = (field: string): string =>
  field.includes('\\') ? field.replace(/\\([\s\S]?)/gu, (_, c: string) => ESCAPES[c] ?? c) : field

function parse (line: string): NewTorrent | null {
  const fields = line.split('\t')
  if (fields.length !== 8) return null
  const [hash, sizeField, filesField, type, seedersField, leechersField, addedField, nameField] =
    fields as [string, string, string, string, string, string, string, string]
  const size = number(sizeField, UNSIGNED, 2 ** 64)
  const files = number(filesField, UNSIGNED, 2 ** 32)
  const seeders = number(seedersField, SIGNED, 2 ** 63)
  const leechers = number(leechersField, SIGNED, 2 ** 63)
  const added = number(addedField, SIGNED, 2 ** 63)
  if (!HASH.test(hash) || size === null || files === null || seeders === null || leechers === null || added === null) return null
  const title = unescape(nameField)
  return {
    hash,
    name: title,
    size,
    files,
    category: CATEGORIES.get(type) ?? 8000,
    swarm: seeders < 0 ? null : { seeders, leechers: Math.max(leechers, 0) },
    added,
    checked: 0,
    // The only file of a torrent has its name.
    contents: files <= 1 && groupOf(title) ? contentsOf([{ path: title, size }]) : null,
    hashV2: null,
  }
}

/** The lines of the input, a chunk's worth at a time. */
async function * lines (input: AsyncIterable<Buffer>): AsyncGenerator<string[]> {
  // The start of a line whose end has not arrived yet.
  let partial: Buffer[] = []
  for await (const chunk of input) {
    // A newline byte is never part of a longer UTF-8 sequence, so cutting at one splits no character.
    const end = chunk.lastIndexOf(10)
    if (end < 0) {
      partial.push(chunk)
      continue
    }
    const head = chunk.subarray(0, end)
    yield (partial.length ? Buffer.concat([...partial, head]) : head).toString().split('\n')
    partial = end + 1 < chunk.length ? [chunk.subarray(end + 1)] : []
  }
  if (partial.length) yield [Buffer.concat(partial).toString()]
}

/** Imports every row, passing each category through `refine`. Malformed lines are skipped and counted. */
export async function importTsv (store: Store, input: AsyncIterable<Buffer>, refine: (category: number, name: string) => number): Promise<{ read: number, added: number, malformed: number }> {
  store.bulk()
  let read = 0
  let added = 0
  let malformed = 0
  let batch: NewTorrent[] = []
  for await (const chunk of lines(input)) {
    for (const line of chunk) {
      read++
      const torrent = parse(line)
      if (!torrent) {
        malformed++
        continue
      }
      torrent.hash = torrent.hash.toLowerCase()
      torrent.category = refine(torrent.category, torrent.name)
      batch.push(torrent)
      if (batch.length === BATCH) {
        added += store.insert(batch)
        batch = []
      }
    }
  }
  added += store.insert(batch)
  store.optimize()
  return { read, added, malformed }
}

/**
 * Adds file names to torrents that are in the index already. Columns: info hash (hex), size, path, in any order of rows
 * (`COPY (SELECT ... FROM torrent_files) TO STDOUT`). BitMagnet keeps a torrent's rows mostly but not always together,
 * so a torrent may be added to more than once. One whose files were known before is left as it is.
 */
export async function importFiles (store: Store, input: AsyncIterable<Buffer>, banned: (name: string, files: TorrentFile[]) => boolean): Promise<{ read: number, torrents: number, malformed: number }> {
  store.bulk()
  const add = store.fileImport(banned)
  let read = 0
  let torrents = 0
  let malformed = 0
  let rows = 0
  let batch = new Map<string, TorrentFile[]>()
  for await (const chunk of lines(input)) {
    for (const line of chunk) {
      if (!line) continue
      read++
      const [hash = '', sizeField = '', path, ...rest] = line.split('\t')
      const size = number(sizeField, UNSIGNED, 2 ** 53)
      if (!HASH.test(hash) || size === null || !path || rest.length) {
        malformed++
        continue
      }
      const key = hash.toLowerCase()
      const files = batch.get(key)
      // The next torrent starts a new batch, so the last one isn't cut in two.
      if (!files && rows >= FILE_ROWS) {
        torrents += add(batch)
        batch = new Map()
        rows = 0
      }
      const file = { path: unescape(path), size }
      if (files) files.push(file)
      else batch.set(key, [file])
      rows++
    }
  }
  torrents += add(batch)
  store.optimize()
  return { read, torrents, malformed }
}
