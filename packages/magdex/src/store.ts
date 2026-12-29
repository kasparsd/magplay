// The index: one SQLite file holding the torrents and a contentless full-text index over their names.
//
// Filters are search tokens. Next to its name, every full-text entry has one private-use character for its seeder
// tier and two for its category (group and exact), so filtering and ranking are doclist intersections.
import { DatabaseSync } from 'node:sqlite'
import type { StatementSync } from 'node:sqlite'
import type { Hash, SearchPage, SearchQuery, Swarm, Torrent } from './types.ts'
import { now } from './types.ts'

const SCHEMA_VERSION = 1
/** A query with at most this many matches is sorted by seeders exactly. That reads every matching row, and each may be
 * a seek on a spinning disk, so this stays small. */
const EXACT_CAP = 500
const MAX_TIER = 12
const MAX_LIMIT = 100
const MAX_OFFSET = 10_000
const MAX_WORDS = 32
const MAX_TEXT_CHARS = 1000
const MAX_CATEGORIES = 32
const MAX_U32 = 0xFFFF_FFFF

const TOKENIZER = 'unicode61 remove_diacritics 2'
const PRIVATE_USE = /\p{Co}/gu
const BLANK = /^\p{White_Space}*$/u
/** node:sqlite refuses to read larger integers, which another writer may have stored as a size. */
const COLUMNS = `hash, name, min(size, ${Number.MAX_SAFE_INTEGER}) AS size, files, category, seeders, leechers, added, checked`

interface Row {
  hash: Uint8Array
  name: string
  size: number
  files: number
  category: number
  seeders: number | null
  leechers: number | null
  added: number
  checked: number
}

const clamp = (n: number, max = Number.MAX_SAFE_INTEGER, min = 0): number => Math.min(Math.max(Math.trunc(n) || 0, min), max)
const blob = (hash: Hash): Buffer => Buffer.from(hash, 'hex')

const tier = (seeders: number | null): number => Math.min(32 - Math.clz32(seeders ?? 0), MAX_TIER)
const tierChar = (tier: number): string => String.fromCodePoint(0xE000 + tier)
const groupChar = (category: number): string => String.fromCodePoint(0xE100 + Math.floor(category / 1000))
/** Newznab ids are multiples of ten. */
const categoryChar = (category: number): string => String.fromCodePoint(0xE200 + Math.min(Math.floor(category / 10), 999))

const indexText = (name: string, seeders: number | null, category: number): string =>
  `${name} ${tierChar(tier(seeders))} ${groupChar(category)} ${categoryChar(category)}`

/** The FTS5 query for the words and categories, or null when nothing is filtered. */
function matchExpr (words: string[], categories: number[]): string | null {
  // Tokens consist of letters, digits and marks, so quoting needs no escapes.
  const terms = words.map(word => `"${word}"`)
  const any = categories.slice(0, MAX_CATEGORIES)
    .map(c => clamp(c, 0xFFFF))
    .map(c => `"${c % 1000 === 0 ? groupChar(c) : categoryChar(c)}"`)
  if (any.length) terms.push(`(${any.join(' OR ')})`)
  return terms.length ? terms.join(' AND ') : null
}

function torrent (row: Row): Torrent {
  return {
    hash: Buffer.from(row.hash).toString('hex'),
    name: row.name,
    size: row.size,
    files: row.files,
    category: row.category,
    swarm: row.seeders === null ? null : { seeders: row.seeders, leechers: row.leechers ?? 0 },
    added: row.added,
    checked: row.checked,
  }
}

function createSchema (db: DatabaseSync): void {
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  if (version === SCHEMA_VERSION) return
  if (version !== 0) throw new Error(`unsupported schema version ${version}`)
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE torrents (
      id INTEGER PRIMARY KEY,
      hash BLOB NOT NULL UNIQUE,
      size INTEGER NOT NULL,
      files INTEGER NOT NULL,
      category INTEGER NOT NULL,
      seeders INTEGER,
      leechers INTEGER,
      added INTEGER NOT NULL,
      checked INTEGER NOT NULL,
      name TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE fts USING fts5(
      text, content='', contentless_delete=1, detail=none, tokenize='${TOKENIZER}'
    );
    PRAGMA user_version = ${SCHEMA_VERSION};
    COMMIT;
  `)
}

function connect (path: string, cacheMb: number): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    // The page size only takes effect on a new database, and only before it switches to WAL.
    db.exec(`
      PRAGMA busy_timeout = 30000;
      PRAGMA page_size = 8192;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA journal_size_limit = 33554432;
      PRAGMA cache_size = -${cacheMb * 1024};
      PRAGMA mmap_size = 0;
      PRAGMA temp_store = MEMORY;
    `)
    createSchema(db)
    // Query text is split by the same tokenizer as the index, so a word can never turn into a phrase,
    // which `detail=none` rejects.
    db.exec(`
      CREATE VIRTUAL TABLE temp.words USING fts5(text, content='', tokenize='${TOKENIZER}');
      CREATE VIRTUAL TABLE temp.vocab USING fts5vocab(temp, words, instance);
    `)
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

function prepare (db: DatabaseSync) {
  // Every run() reports the last insert rowid, and the full-text index writes rows of its own with ids beyond 2^53,
  // which are only readable as bigints.
  const write = (sql: string): StatementSync => {
    const statement = db.prepare(sql)
    statement.setReadBigInts(true)
    return statement
  }
  return {
    insert: write(`INSERT INTO torrents (hash, size, files, category, seeders, leechers, added, checked, name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING`),
    index: write('INSERT INTO fts (rowid, text) VALUES (?, ?)'),
    unindex: write('DELETE FROM fts WHERE rowid = ?'),
    find: db.prepare('SELECT id, seeders, category, name FROM torrents WHERE hash = ?'),
    update: write('UPDATE torrents SET seeders = ?, leechers = ?, checked = ? WHERE id = ?'),
    known: db.prepare('SELECT 1 FROM torrents WHERE hash = ?'),
    byHash: db.prepare(`SELECT ${COLUMNS} FROM torrents WHERE hash = ?`),
    byId: db.prepare(`SELECT ${COLUMNS} FROM torrents WHERE id = ?`),
    seeders: db.prepare('SELECT coalesce(seeders, 0) AS seeders FROM torrents WHERE id = ?'),
    matching: db.prepare('SELECT rowid AS id FROM fts WHERE fts MATCH ? ORDER BY rowid DESC LIMIT ? OFFSET ?'),
    newest: db.prepare('SELECT id FROM torrents ORDER BY id DESC LIMIT ? OFFSET ?'),
    clearWords: write("INSERT INTO temp.words (words) VALUES ('delete-all')"),
    addWords: write('INSERT INTO temp.words (rowid, text) VALUES (1, ?)'),
    words: db.prepare('SELECT term FROM temp.vocab ORDER BY "offset" LIMIT ?'),
  } satisfies Record<string, StatementSync>
}

export class Store {
  #db: DatabaseSync
  #sql: ReturnType<typeof prepare>
  /** Rows are never deleted, so this is also the highest id. */
  #count: number

  constructor (path: string, cacheMb: number) {
    this.#db = connect(path, cacheMb)
    this.#sql = prepare(this.#db)
    this.#count = (this.#db.prepare('SELECT coalesce(max(id), 0) AS id FROM torrents').get() as { id: number }).id
  }

  /** Sorted by seeders, a query with more than EXACT_CAP matches is ordered by (seeder tier, newest) across pages and
   * by seeders within each page. A page is a slice of that fixed order, so paging neither repeats nor skips rows. */
  search (q: SearchQuery): SearchPage {
    const limit = clamp(q.limit, MAX_LIMIT, 1)
    const offset = clamp(q.offset, MAX_OFFSET)
    const words = this.#words(q.text)
    if (!words.length && !BLANK.test(q.text)) return { items: [], hasMore: false }
    const expr = matchExpr(words, q.categories)

    // One snapshot for the whole search.
    const { items, more } = this.#transaction('BEGIN', () => {
      if (q.sort === 'added') {
        const ids = this.#ids(expr, limit + 1, offset)
        return { items: this.#rows(ids.slice(0, limit)), more: ids.length > limit }
      }
      const matches = this.#ids(expr, EXACT_CAP + 1, 0)
      if (matches.length <= EXACT_CAP) {
        const ranked = matches
          .map(id => ({ id, seeders: (this.#sql.seeders.get(id) as { seeders: number }).seeders }))
          .sort((a, b) => b.seeders - a.seeders || b.id - a.id)
        const page = ranked.slice(offset, offset + limit).map(row => row.id)
        return { items: this.#rows(page), more: ranked.length > offset + limit }
      }
      const wanted = offset + limit + 1
      const found: number[] = []
      for (let t = MAX_TIER; t >= 0 && found.length < wanted; t--) {
        const token = `"${tierChar(t)}"`
        found.push(...this.#ids(expr === null ? token : `${expr} AND ${token}`, wanted - found.length, 0))
      }
      // The sort is stable, so equal counts stay newest first.
      const items = this.#rows(found.slice(offset, offset + limit))
        .sort((a, b) => (b.swarm?.seeders ?? 0) - (a.swarm?.seeders ?? 0))
      return { items, more: found.length > offset + limit }
    })
    // A larger offset would be clamped and repeat rows, so the results end there.
    return { items, hasMore: more && offset + limit <= MAX_OFFSET }
  }

  get (hash: Hash): Torrent | null {
    const row = this.#sql.byHash.get(blob(hash)) as Row | undefined
    return row ? torrent(row) : null
  }

  /** Those of `hashes` that are not indexed yet. */
  unknown (hashes: Hash[]): Hash[] {
    return hashes.filter(hash => this.#sql.known.get(blob(hash)) === undefined)
  }

  /** Adds a batch in one transaction, ignoring known hashes. Returns the number added. */
  insert (batch: Torrent[]): number {
    const added = this.#transaction('BEGIN IMMEDIATE', () => {
      let added = 0
      for (const t of batch) {
        const name = t.name.replace(PRIVATE_USE, '')
        const category = clamp(t.category, 0xFFFF)
        const seeders = t.swarm ? clamp(t.swarm.seeders, MAX_U32) : null
        const { changes, lastInsertRowid } = this.#sql.insert.run(
          blob(t.hash), clamp(t.size), clamp(t.files, MAX_U32), category,
          seeders, t.swarm ? clamp(t.swarm.leechers, MAX_U32) : null,
          clamp(t.added), clamp(t.checked), name
        )
        if (changes) {
          this.#sql.index.run(lastInsertRowid, indexText(name, seeders, category))
          added++
        }
      }
      return added
    })
    this.#count += added
    return added
  }

  /** Records fresh swarm counts. Unknown hashes are ignored. */
  updateCounts (batch: Array<{ hash: Hash, swarm: Swarm }>): void {
    const checked = now()
    this.#transaction('BEGIN IMMEDIATE', () => {
      for (const { hash, swarm } of batch) {
        const found = this.#sql.find.get(blob(hash)) as Pick<Row, 'seeders' | 'category' | 'name'> & { id: number } | undefined
        if (!found) continue
        const seeders = clamp(swarm.seeders, MAX_U32)
        this.#sql.update.run(seeders, clamp(swarm.leechers, MAX_U32), checked, found.id)
        if (tier(found.seeders) !== tier(seeders)) {
          this.#sql.unindex.run(found.id)
          this.#sql.index.run(found.id, indexText(found.name, seeders, found.category))
        }
      }
    })
  }

  count (): number {
    return this.#count
  }

  /** Merges the full-text index into one segment. */
  optimize (): void {
    this.#db.exec("INSERT INTO fts (fts) VALUES ('optimize')")
    // The merge rewrites the whole index through the WAL; give that space back.
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  close (): void {
    this.#db.close()
  }

  #transaction<T> (begin: 'BEGIN' | 'BEGIN IMMEDIATE', run: () => T): T {
    this.#db.exec(begin)
    try {
      const result = run()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      // Some errors, like a full disk, have rolled back already.
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /** The words of a user's query, as the index would tokenize them. */
  #words (text: string): string[] {
    if (BLANK.test(text)) return []
    // A code point is at most two UTF-16 units.
    const chars = Array.from(text.slice(0, 2 * MAX_TEXT_CHARS)).slice(0, MAX_TEXT_CHARS).join('')
    this.#sql.clearWords.run()
    this.#sql.addWords.run(chars.replace(PRIVATE_USE, ' '))
    return this.#sql.words.all(MAX_WORDS).map(row => (row as { term: string }).term)
  }

  /** Matching ids, newest first. */
  #ids (expr: string | null, limit: number, offset: number): number[] {
    const rows = expr === null ? this.#sql.newest.all(limit, offset) : this.#sql.matching.all(expr, limit, offset)
    return rows.map(row => (row as { id: number }).id)
  }

  #rows (ids: number[]): Torrent[] {
    return ids.map(id => torrent(this.#sql.byId.get(id) as unknown as Row))
  }
}
