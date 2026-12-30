// Adds another index to this one.
//
// The other index has no file names, only what they were indexed as: `file_fts` keeps no text. Its words can be read back, though, and
// words are all that a new entry needs.
import { existsSync, realpathSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { COLUMNS, VERSION, torrent } from './store.ts'
import type { Merged, Row, Store } from './store.ts'
import { MAX_ENTRIES } from './text.ts'
import type { Hash, Torrent } from './types.ts'

const BATCH = 5000
/** A batch ends early at this many files, which may be 128 per torrent. */
const BATCH_FILES = 50_000

export interface MergeResult extends Merged {
  read: number
}

type SourceTorrent = Torrent & { id: number, entries: number, hasFiles: boolean }

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Opens an index to read from, one that can be merged into the index at `target`. */
export function openSource (source: string, target: string, cacheMb: number): DatabaseSync {
  const stat = statSync(source, { bigint: true, throwIfNoEntry: false })
  if (!stat) throw new Error(`${source} does not exist`)
  if (!stat.isFile()) throw new Error(`${source} is not a file; give the path of an index.db`)
  const own = statSync(target, { bigint: true, throwIfNoEntry: false })
  if (own && own.dev === stat.dev && own.ino === stat.ino) throw new Error(`${source} is the index to merge into; give another one`)

  // SQLite looks for the WAL next to the real file, too.
  const file = realpathSync(source)
  const url = pathToFileURL(file)
  // Without a WAL nothing is missed by reading the file alone, which also works where SQLite can't create its -shm file.
  const wal = existsSync(`${file}-wal`)
  if (!wal) url.searchParams.set('immutable', '1')
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(url, { readOnly: true })
    // The default `temp_store` stays: reading the words sorts more than fits in memory.
    db.exec(`PRAGMA busy_timeout = 30000; PRAGMA cache_size = -${cacheMb * 1024}`)
    const tables = db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('torrents', 'fts', 'file_fts')").get() as { n: number }
    if (tables.n !== 3) throw new Error(`${source} is not an index of magdex`)
    const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version > VERSION) throw new Error(`${source} is from a newer version of magdex (schema ${version}, this one knows ${VERSION})`)
    if (version < VERSION) throw new Error(`${source} is from an older version of magdex (schema ${version}, this one needs ${VERSION}); open it once with this version to upgrade it`)
    // One snapshot of an index that may be in use.
    db.exec('BEGIN')
    return db
  } catch (error) {
    db?.close()
    const code = (error as { errcode?: number }).errcode
    if (code === undefined) throw error
    if ((code & 0xFF) === 26) throw new Error(`${source} is not an index of magdex`, { cause: error })
    throw new Error(wal
      ? `cannot read ${source} with the changes in its -wal file, which takes a folder that can be written: ${message(error)}`
      : `cannot read ${source}: ${message(error)}`, { cause: error })
  }
}

/** Reads the words of files, one entry after the other, for torrents in ascending order of id. */
function fileReader (db: DatabaseSync): (id: number) => string[] {
  db.exec('CREATE VIRTUAL TABLE temp.entries USING fts5vocab(main, file_fts, instance)')
  const rows = db.prepare(`SELECT doc / ${MAX_ENTRIES} AS id, group_concat(term, ' ') AS text FROM temp.entries GROUP BY doc ORDER BY doc`)
    .iterate() as Iterator<{ id: number, text: string }, undefined>
  // The first read sorts all words of the index, which takes minutes for a large one, so it waits until one is needed.
  let next: IteratorResult<{ id: number, text: string }, undefined> | undefined
  return id => {
    next ??= rows.next()
    while (!next.done && next.value.id < id) next = rows.next()
    const texts = []
    while (!next.done && next.value.id === id) {
      texts.push(next.value.text)
      next = rows.next()
    }
    return texts
  }
}

function * batches (db: DatabaseSync): Generator<SourceTorrent[]> {
  let batch: SourceTorrent[] = []
  let files = 0
  for (const row of db.prepare(`SELECT id, entries, ${COLUMNS} FROM torrents ORDER BY id`).iterate()) {
    const { id, entries, ...rest } = row as unknown as Row & { id: number, entries: number }
    batch.push({ ...torrent(rest), id, entries, hasFiles: rest.videos !== null || entries > 0 })
    files += entries
    if (batch.length < BATCH && files < BATCH_FILES) continue
    yield batch
    batch = []
    files = 0
  }
  if (batch.length) yield batch
}

/** Adds the torrents, newer counts and missing file lists of `source`, which `openSource` opened. */
export async function mergeInto (store: Store, source: DatabaseSync, onProgress?: (read: number, total: number) => void): Promise<MergeResult> {
  store.bulk()
  // Rows are never deleted, so the highest id is their number.
  const { total } = source.prepare('SELECT coalesce(max(id), 0) AS total FROM torrents').get() as { total: number }
  const result: MergeResult = { read: 0, added: 0, counted: 0, filesAdded: 0 }
  onProgress?.(0, total)
  const filesOf = fileReader(source)
  for (const batch of batches(source)) {
    const { added, counted, filesAdded } = store.merge(batch, wanted => {
      const texts = new Map<Hash, string[]>()
      for (const t of wanted) if (t.entries) texts.set(t.hash, filesOf(t.id))
      return texts
    })
    result.read += batch.length
    result.added += added
    result.counted += counted
    result.filesAdded += filesAdded
    onProgress?.(result.read, total)
    // Everything else blocks; signals get their turn here.
    await setImmediate()
  }
  return result
}
