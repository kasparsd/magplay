// The index: one SQLite file holding the torrents and two contentless full-text indexes, over their names and their files.
//
// Files have an index of their own, with one entry per file, because it is several times the size and hardly changes: a
// torrent's name is indexed again whenever its seeder tier changes. It is only read when names don't fill a page.
//
// Filters are search tokens. Next to its name, every full-text entry has one private-use character for its seeder
// tier and two for its category (group and exact), so filtering and ranking are doclist intersections.
import { DatabaseSync } from 'node:sqlite'
import type { StatementSync } from 'node:sqlite'
import type { ImdbTitle } from 'title-matcher'
import { MAX_ENTRIES, canonical, contentsOf, fileTexts, fileWords, searchText, searchable } from './text.ts'
import { TITLE_SCHEMA, TitleStore } from './title-store.ts'
import type { TitleState } from './title-store.ts'
import type { BrowseQuery, Count, Hash, NewTorrent, SearchPage, SearchQuery, Swarm, Title, TitleCounts, TitleFilter, TitlePage, Torrent, TorrentFile } from './types.ts'
import { now } from './types.ts'

/** A query with at most this many matches is sorted by seeders exactly. That reads every matching row, and each may be
 * a seek on a spinning disk, so this stays small. */
const EXACT_CAP = 500
/** The most torrents found by their files in one search, the newest first. Each costs a read, too. */
const FILE_CAP = 200
const MAX_TIER = 12
const MAX_LIMIT = 100
const MAX_OFFSET = 10_000
const MAX_WORDS = 32
/** Releases sent with each title of a page: enough to tell whether one plays in a browser. Each costs a read. */
const TOP_RELEASES = 3
const MAX_RELEASES = 500
const MAX_TEXT_CHARS = 1000
const MAX_CATEGORIES = 32
const MAX_U32 = 0xFFFF_FFFF

const TOKENIZER = 'unicode61 remove_diacritics 2'
const PRIVATE_USE = /\p{Co}/gu
const BLANK = /^\p{White_Space}*$/u
/** node:sqlite refuses to read larger integers, which another writer may have stored as a size. */
export const COLUMNS = `hash, name, min(size, ${Number.MAX_SAFE_INTEGER}) AS size, files, category, seeders, leechers, added, checked,
  videos, min(largest_video, ${Number.MAX_SAFE_INTEGER}) AS largest, flags, hash_v2 AS v2`

export interface Row {
  hash: Uint8Array
  name: string
  size: number
  files: number
  category: number
  seeders: number | null
  leechers: number | null
  added: number
  checked: number
  videos: number | null
  largest: number | null
  flags: number | null
  v2: Uint8Array | null
}

const SUBTITLES = 1
const PROGRAMS = 2

const clamp = (n: number, max = Number.MAX_SAFE_INTEGER, min = 0): number => Math.min(Math.max(Math.trunc(n) || 0, min), max)
const blob = (hash: Hash): Buffer => Buffer.from(hash, 'hex')

const tier = (seeders: number | null): number => Math.min(32 - Math.clz32(seeders ?? 0), MAX_TIER)
const tierChar = (tier: number): string => String.fromCodePoint(0xE000 + tier)
const groupChar = (category: number): string => String.fromCodePoint(0xE100 + Math.floor(category / 1000))
/** Newznab ids are multiples of ten. */
const categoryChar = (category: number): string => String.fromCodePoint(0xE200 + Math.min(Math.floor(category / 10), 999))

const indexText = (name: string, seeders: number | null, category: number): string =>
  `${searchText(name)} ${tierChar(tier(seeders))} ${groupChar(category)} ${categoryChar(category)}`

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

export function torrent (row: Row): Torrent {
  return {
    hash: Buffer.from(row.hash).toString('hex'),
    name: row.name,
    size: row.size,
    files: row.files,
    category: row.category,
    swarm: row.seeders === null ? null : { seeders: row.seeders, leechers: row.leechers ?? 0 },
    added: row.added,
    checked: row.checked,
    contents: row.videos === null
      ? null
      : { videos: row.videos, largestVideo: row.largest ?? 0, subtitles: !!(row.flags! & SUBTITLES), programs: !!(row.flags! & PROGRAMS) },
    hashV2: row.v2 && Buffer.from(row.v2).toString('hex'),
  }
}

/** The columns for what a file list says. */
const facts = (c: Torrent['contents']): [number | null, number | null, number | null] =>
  c ? [clamp(c.videos, MAX_U32), clamp(c.largestVideo), (c.subtitles ? SUBTITLES : 0) | (c.programs ? PROGRAMS : 0)] : [null, null, null]

/** The schema a new database gets. Its version is BASELINE; older ones can't be upgraded. */
const BASELINE = 2
const SCHEMA = `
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
    -- NULL when the file list was never seen.
    videos INTEGER,
    largest_video INTEGER,
    flags INTEGER,
    -- How many entries file_fts has for it.
    entries INTEGER NOT NULL,
    name TEXT NOT NULL,
    hash_v2 BLOB
  );
  CREATE VIRTUAL TABLE fts USING fts5(text, content='', contentless_delete=1, detail=none, tokenize='${TOKENIZER}');
  CREATE VIRTUAL TABLE file_fts USING fts5(text, content='', columnsize=0, detail=none, tokenize='${TOKENIZER}');`

/**
 * SQL that takes a database from each version to the next, starting at BASELINE. A new database runs them all after SCHEMA, so both ways
 * end in the same place, and a released step is never edited. They run before the first search, so they may only do what is quick on a
 * large index: create a table, or add a column that is NULL or a constant. docs/plans/magdex.md says how to handle the rest.
 */
const MIGRATIONS: readonly string[] = [TITLE_SCHEMA]
/** The version of a database this one made or upgraded. */
export const VERSION = BASELINE + MIGRATIONS.length

/** Brings a database to the newest version in one transaction. */
export function migrate (db: DatabaseSync, steps = MIGRATIONS): void {
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  const newest = BASELINE + steps.length
  if (version === newest) return
  if (version > newest) throw new Error(`index.db is from a newer version of magdex (schema ${version}, this one knows ${newest})`)
  if (version && version < BASELINE) throw new Error(`index.db is too old to upgrade (schema ${version}); delete it to start a new one`)
  const pending = version ? steps.slice(version - BASELINE) : [SCHEMA, ...steps]
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const step of pending) db.exec(step)
    db.exec(`PRAGMA user_version = ${newest}; COMMIT`)
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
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
    migrate(db)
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
    insert: write(`INSERT INTO torrents (hash, size, files, category, seeders, leechers, added, checked, name,
      videos, largest_video, flags, entries, hash_v2) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING`),
    index: write('INSERT INTO fts (rowid, text) VALUES (?, ?)'),
    unindex: write('DELETE FROM fts WHERE rowid = ?'),
    indexFile: write('INSERT INTO file_fts (rowid, text) VALUES (?, ?)'),
    findFiles: db.prepare('SELECT id, name, category, videos, largest_video AS largest, flags, entries FROM torrents WHERE hash = ?'),
    setFiles: write('UPDATE torrents SET videos = ?, largest_video = ?, flags = ?, entries = ? WHERE id = ?'),
    matchingFiles: db.prepare('SELECT rowid AS id FROM file_fts WHERE file_fts MATCH ? ORDER BY rowid DESC'),
    find: db.prepare('SELECT id, seeders, leechers, checked, category, name, title, videos, entries FROM torrents WHERE hash = ?'),
    update: write('UPDATE torrents SET seeders = ?, leechers = ?, checked = ? WHERE id = ?'),
    counted: db.prepare('SELECT seeders, checked FROM torrents WHERE hash = ?'),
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

/** A known torrent, as `find` reads it. */
type Known = Pick<Row, 'seeders' | 'leechers' | 'checked' | 'category' | 'name' | 'videos'> & { id: number, title: number | null, entries: number }

/** What a merge did to the index. */
export interface Merged {
  added: number
  /** Known torrents that took the other index's count. */
  counted: number
  /** Known torrents that took the other index's file list. */
  filesAdded: number
}

export class Store {
  #db: DatabaseSync
  #sql: ReturnType<typeof prepare>
  #titles: TitleStore
  /** Rows are never deleted, so this is also the highest id. */
  #count: number

  constructor (path: string, cacheMb: number) {
    this.#db = connect(path, cacheMb)
    this.#sql = prepare(this.#db)
    this.#titles = new TitleStore(this.#db)
    this.#count = (this.#db.prepare('SELECT coalesce(max(id), 0) AS id FROM torrents').get() as { id: number }).id
  }

  /** Sorted by seeders, a query with more than EXACT_CAP matches is ordered by (seeder tier, newest) across pages and
   * by seeders within each page. A page is a slice of that fixed order, so paging neither repeats nor skips rows.
   * With fewer, torrents that match by one of their files follow those that match by name. */
  search (q: SearchQuery): SearchPage {
    const limit = clamp(q.limit, MAX_LIMIT, 1)
    const offset = clamp(q.offset, MAX_OFFSET)
    const words = this.#words(q.text)
    if (!words.length && !BLANK.test(q.text)) return { items: [], hasMore: false }
    const expr = matchExpr(words, q.categories)
    const inFile = fileWords(words)
    const fileExpr = inFile.length ? matchExpr(inFile, q.categories) : null

    // One snapshot for the whole search.
    const { items, more } = this.#transaction('BEGIN', () => {
      if (q.sort === 'added') {
        if (fileExpr === null) {
          const ids = this.#ids(expr, limit + 1, offset)
          return { items: this.#rows(ids.slice(0, limit)), more: ids.length > limit }
        }
        const wanted = offset + limit + 1
        const ids = [...new Set([...this.#ids(expr, wanted, 0), ...this.#byFile(fileExpr, wanted)])].sort((a, b) => b - a)
        return { items: this.#rows(ids.slice(offset, offset + limit)), more: ids.length >= wanted }
      }
      const matches = this.#ids(expr, EXACT_CAP + 1, 0)
      if (matches.length <= EXACT_CAP) {
        const ranked = this.#ranked(matches)
        if (fileExpr !== null && ranked.length <= offset + limit) ranked.push(...this.#ranked(this.#byFile(fileExpr, FILE_CAP, new Set(matches))))
        const page = ranked.slice(offset, offset + limit)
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

  /**
   * Of these torrents, the one that gains most from a new count; null when all were counted since `before` or are unknown. Those
   * without seeders come first, because they are the ones a search hides, and then those counted longest ago.
   */
  stalest (hashes: Hash[], before: number): { hash: Hash, seeders: number | null } | null {
    let best: { hash: Hash, seeders: number | null, checked: number } | null = null
    for (const hash of hashes) {
      const row = this.#sql.counted.get(blob(hash)) as { seeders: number | null, checked: number } | undefined
      if (!row || row.checked >= before) continue
      const order = best && (Number(!!row.seeders) - Number(!!best.seeders) || row.checked - best.checked)
      if (order === null || order < 0) best = { hash, ...row }
    }
    return best && { hash: best.hash, seeders: best.seeders }
  }

  /** Adds a batch in one transaction, ignoring known hashes. Returns the number added. */
  insert (batch: NewTorrent[]): number {
    const added = this.#transaction('BEGIN IMMEDIATE', () => {
      let added = 0
      for (const t of batch) if (this.#add(t, name => fileTexts(name, t.paths ?? []))) added++
      return added
    })
    this.#count += added
    return added
  }

  /** Records fresh swarm counts. Unknown hashes are ignored, and seeders nobody could count stay as they were. */
  updateCounts (batch: Array<{ hash: Hash, swarm: Count }>): void {
    const checked = now()
    this.#transaction('BEGIN IMMEDIATE', () => {
      for (const { hash, swarm } of batch) {
        const found = this.#find(hash)
        if (!found) continue
        if (swarm.seeders === null) {
          this.#sql.update.run(found.seeders, Math.max(found.leechers ?? 0, clamp(swarm.leechers, MAX_U32)), checked, found.id)
        } else {
          this.#setCount(found, swarm, checked)
        }
      }
    })
  }

  /**
   * Adds a batch from another index, in one transaction. A known torrent takes a count that is newer than its own, or its first, and a file
   * list when it has none. `textsOf` gives the file entries of those that need them, in the order of the batch; `hasFiles` says which have a list.
   */
  merge<T extends Torrent & { hasFiles: boolean }> (batch: T[], textsOf: (wanted: T[]) => Map<Hash, string[]>): Merged {
    const known: Array<{ t: T, found: Known, count: boolean, fill: boolean }> = []
    const fresh: T[] = []
    const wanted: T[] = []
    for (const t of batch) {
      const found = this.#find(t.hash)
      // A list without a searchable file has no entries, and is a list all the same.
      const fill = t.hasFiles && (!found || (found.videos === null && found.entries === 0))
      if (fill) wanted.push(t)
      if (!found) fresh.push(t)
      // Without a number of seeders there is no count to take, and none to keep, whatever its date. Imported counts have no date and lose
      // to any that has one.
      else known.push({ t, found, fill, count: t.swarm !== null && (found.seeders === null || t.checked > found.checked) })
    }
    const texts = textsOf(wanted)
    // The full-text indexes write a segment to disk whenever an id is lower than the one before it. New torrents get the highest.
    const changed = known.filter(k => k.count || k.fill).sort((a, b) => a.found.id - b.found.id)
    if (!changed.length && !fresh.length) return { added: 0, counted: 0, filesAdded: 0 }

    const merged = this.#transaction('BEGIN IMMEDIATE', () => {
      const merged: Merged = { added: 0, counted: 0, filesAdded: 0 }
      for (const { t, found, count, fill } of changed) {
        if (count) {
          this.#setCount(found, t.swarm!, t.checked)
          merged.counted++
        }
        if (fill) {
          const files = texts.get(t.hash) ?? []
          this.#indexFiles(found.id, 0, files, found.category)
          this.#sql.setFiles.run(...facts(t.contents), files.length, found.id)
          merged.filesAdded++
        }
      }
      for (const t of fresh) if (this.#add(t, () => texts.get(t.hash) ?? [])) merged.added++
      return merged
    })
    this.#count += merged.added
    return merged
  }

  /**
   * Returns a function that adds batches of file lists, by info hash, to torrents that had none when it was made, and says
   * how many torrents were new to it. A torrent may come back in a later batch.
   */
  fileImport (banned: (name: string, files: TorrentFile[]) => boolean): (batch: Map<Hash, TorrentFile[]>) => number {
    // One bit per torrent: those this import has given files.
    const ours = new Uint8Array((this.#count >> 3) + 1)
    type Found = Pick<Row, 'name' | 'category' | 'videos' | 'largest' | 'flags'> & { id: number, entries: number }
    return batch => this.#transaction('BEGIN IMMEDIATE', () => {
      let added = 0
      const found: Array<Found & { files: TorrentFile[] }> = []
      for (const [hash, files] of batch) {
        const row = this.#sql.findFiles.get(blob(hash)) as Found | undefined
        if (row) found.push({ ...row, files })
      }
      // The full-text index writes a segment to disk whenever an id is lower than the one before it.
      for (const { id, name, category, videos, largest, flags, entries, files } of found.sort((a, b) => a.id - b.id)) {
        const known = !!(ours[id >> 3]! & (1 << (id & 7)))
        if ((videos !== null && !known) || banned(name, files)) continue
        if (!known) added++
        ours[id >> 3]! |= 1 << (id & 7)
        const texts = fileTexts(name, searchable(files)).slice(0, MAX_ENTRIES - entries)
        this.#indexFiles(id, entries, texts, category)
        const [v, l, f] = facts(contentsOf(files))
        this.#sql.setFiles.run((videos ?? 0) + v!, Math.max(largest ?? 0, l!), (flags ?? 0) | f!, entries + texts.length, id)
      }
      return added
    })
  }

  /** Whether there are titles to browse. */
  hasTitles (): boolean {
    return this.#titles.any()
  }

  browse (q: BrowseQuery): TitlePage {
    const limit = clamp(q.limit, MAX_LIMIT, 1)
    const offset = clamp(q.offset, MAX_OFFSET)
    return this.#transaction('BEGIN', () => {
      const found = this.#titles.browse({ ...q, limit: limit + 1, offset }, TOP_RELEASES)
      return {
        items: found.slice(0, limit).map(({ title, releases }) => ({ title, top: this.#rows(releases) })),
        hasMore: found.length > limit && offset + limit <= MAX_OFFSET,
      }
    })
  }

  titleCounts (filter: TitleFilter): TitleCounts {
    return this.#titles.counts(filter)
  }

  /** A title and its most seeded releases. */
  title (imdb: string, limit: number): { title: Title, releases: Torrent[] } | null {
    return this.#transaction('BEGIN', () => {
      const found = this.#titles.title(imdb, clamp(limit, MAX_RELEASES, 1))
      return found && { title: found.title, releases: this.#rows(found.releases) }
    })
  }

  /** The newest torrents of a category, with their titles. */
  latest (category: number, limit: number): Array<{ torrent: Torrent, title: Title | null }> {
    return this.#transaction('BEGIN', () => {
      const ids = this.#ids(matchExpr([], [category]), clamp(limit, MAX_LIMIT, 1), 0)
      const torrents = this.#rows(ids)
      return torrents.map((torrent, i) => ({ torrent, title: this.#titles.ofTorrent(ids[i]!) }))
    })
  }

  titleState (): TitleState | null {
    return this.#titles.state()
  }

  addTitles (titles: ImdbTitle[]): void {
    this.#transaction('BEGIN IMMEDIATE', () => { this.#titles.add(titles) })
  }

  /** Call after the last `addTitles`, with the time; `linkTitles` then has work. */
  titlesFetched (at: number): void {
    this.#titles.fetched(at)
  }

  /** Matches torrents to titles for about `ms`. */
  linkTitles (ms: number): TitleState | null {
    return this.#transaction('BEGIN IMMEDIATE', () => this.#titles.link(ms))
  }

  count (): number {
    return this.#count
  }

  /**
   * For a long run of inserts: lets the WAL reach 256 MiB, instead of 8, before it is copied into the database. The
   * same pages change again and again, and each copy writes them to scattered places, which a hard disk is slow at.
   */
  bulk (): void {
    this.#db.exec('PRAGMA wal_autocheckpoint = 32768')
  }

  /** Merges each full-text index into one segment. */
  optimize (): void {
    this.#db.exec("INSERT INTO fts (fts) VALUES ('optimize')")
    this.#db.exec("INSERT INTO file_fts (file_fts) VALUES ('optimize')")
    // The merges rewrite both indexes through the WAL; give that space back.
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

  #find (hash: Hash): Known | undefined {
    return this.#sql.find.get(blob(hash)) as Known | undefined
  }

  /** Adds a torrent with its file entries, in the caller's transaction. False when it is known. */
  #add (t: Torrent, textsOf: (name: string) => string[]): boolean {
    const name = t.name.replace(PRIVATE_USE, '')
    const category = clamp(t.category, 0xFFFF)
    const seeders = t.swarm ? clamp(t.swarm.seeders, MAX_U32) : null
    const texts = textsOf(name)
    const { changes, lastInsertRowid } = this.#sql.insert.run(
      blob(t.hash), clamp(t.size), clamp(t.files, MAX_U32), category,
      seeders, t.swarm ? clamp(t.swarm.leechers, MAX_U32) : null,
      clamp(t.added), clamp(t.checked), name,
      ...facts(t.contents), texts.length, t.hashV2 === null ? null : blob(t.hashV2)
    )
    if (!changes) return false
    const id = Number(lastInsertRowid)
    this.#sql.index.run(id, indexText(name, seeders, category))
    this.#indexFiles(id, 0, texts, category)
    this.#titles.assign(id, name, clamp(t.size), category, seeders)
    return true
  }

  /** Gives a torrent a count with seeders, in the caller's transaction. */
  #setCount (found: Known, swarm: Swarm, checked: number): void {
    const seeders = clamp(swarm.seeders, MAX_U32)
    this.#sql.update.run(seeders, clamp(swarm.leechers, MAX_U32), checked, found.id)
    if (found.title !== null) this.#titles.counted(found.id, found.title, found.seeders, seeders)
    if (tier(found.seeders) !== tier(seeders)) {
      this.#sql.unindex.run(found.id)
      this.#sql.index.run(found.id, indexText(found.name, seeders, found.category))
    }
  }

  /** The words of a user's query, as the index would tokenize them. */
  #words (text: string): string[] {
    if (BLANK.test(text)) return []
    // A code point is at most two UTF-16 units.
    const chars = Array.from(text.slice(0, 2 * MAX_TEXT_CHARS)).slice(0, MAX_TEXT_CHARS).join('')
    this.#sql.clearWords.run()
    this.#sql.addWords.run(chars.replace(PRIVATE_USE, ' '))
    return this.#sql.words.all(MAX_WORDS).map(row => canonical((row as { term: string }).term))
  }

  /** Matching ids, newest first. */
  #ids (expr: string | null, limit: number, offset: number): number[] {
    const rows = expr === null ? this.#sql.newest.all(limit, offset) : this.#sql.matching.all(expr, limit, offset)
    return rows.map(row => (row as { id: number }).id)
  }

  /** By seeders, then newest. */
  #ranked (ids: number[]): number[] {
    return ids
      .map(id => ({ id, seeders: (this.#sql.seeders.get(id) as { seeders: number }).seeders }))
      .sort((a, b) => b.seeders - a.seeders || b.id - a.id)
      .map(row => row.id)
  }

  /** Torrents with a file that matches, newest first, without those in `except`. */
  #byFile (expr: string, limit: number, except?: Set<number>): number[] {
    const found: number[] = []
    let last = 0
    for (const row of this.#sql.matchingFiles.iterate(expr)) {
      const id = Math.floor((row as { id: number }).id / MAX_ENTRIES)
      if (id === last) continue
      last = id
      if (except?.has(id)) continue
      if (found.push(id) === limit) break
    }
    return found
  }

  #indexFiles (id: number, from: number, texts: string[], category: number): void {
    texts.forEach((text, i) => this.#sql.indexFile.run(id * MAX_ENTRIES + from + i, `${text.replace(PRIVATE_USE, ' ')} ${groupChar(category)} ${categoryChar(category)}`))
  }

  #rows (ids: number[]): Torrent[] {
    return ids.map(id => torrent(this.#sql.byId.get(id) as unknown as Row))
  }
}
