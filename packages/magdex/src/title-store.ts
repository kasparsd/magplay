// Films and series in the index: IMDb's titles, which torrents are releases of them, and browsing them.
//
// A title keeps the most seeders, the newest torrent and the resolutions of its releases, so a page of titles, the
// filters and their counts all come from one covering index, without reading titles or torrents.
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { calledTitle, matchTitle, statedId, titleKeys } from 'title-matcher'
import type { ImdbTitle, KnownTitle, TitleType } from 'title-matcher'
import type { BrowseQuery, Title, TitleCounts, TitleFilter } from './types.ts'

export const TITLE_SCHEMA = `
  -- The title it is a release of; NULL when that isn't known.
  ALTER TABLE torrents ADD COLUMN title INTEGER;
  CREATE TABLE titles (
    -- The number in its IMDb id.
    id INTEGER PRIMARY KEY,
    -- 2000 for films, 5000 for series: their Newznab groups.
    type INTEGER NOT NULL,
    -- 0 when unknown.
    year INTEGER NOT NULL,
    -- Bits of the genres table.
    genres INTEGER NOT NULL,
    -- From its releases: resolutions as bits, the most seeders, the newest torrent and how many there are.
    resolutions INTEGER NOT NULL DEFAULT 0,
    seeders INTEGER NOT NULL DEFAULT 0,
    newest INTEGER NOT NULL DEFAULT 0,
    releases INTEGER NOT NULL DEFAULT 0,
    -- 0 when unknown.
    runtime INTEGER NOT NULL,
    votes INTEGER NOT NULL,
    rating REAL,
    title TEXT NOT NULL
  );
  CREATE INDEX titles_seeded ON titles (type, seeders DESC, newest DESC, year, genres, resolutions) WHERE releases > 0;
  CREATE INDEX titles_newest ON titles (type, newest DESC, year, genres, resolutions) WHERE releases > 0;
  CREATE TABLE genres (bit INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
  -- What titles are found by in release names.
  CREATE TABLE title_keys (key TEXT NOT NULL, title INTEGER NOT NULL, kind INTEGER NOT NULL, PRIMARY KEY (key, title)) WITHOUT ROWID;
  CREATE TABLE title_torrents (title INTEGER NOT NULL, torrent INTEGER NOT NULL, seeders INTEGER NOT NULL, PRIMARY KEY (title, torrent)) WITHOUT ROWID;
  -- One row: when the titles were fetched, how many there are, and the last torrent that was matched to them (NULL after all were).
  CREATE TABLE title_state (id INTEGER PRIMARY KEY CHECK (id = 1), fetched INTEGER NOT NULL, count INTEGER NOT NULL, linked INTEGER);`

/** IMDb has 28 genres; SQLite's integers and JavaScript's bitwise operators have room for 31. */
const MAX_GENRES = 31
/** Torrents matched between looks at the clock. */
const LINK_STEP = 50

const MOVIE = 2000
const SERIES = 5000
const OTHER = 8000

/** Resolutions a title's releases come in, as bits: what Explore filters by. */
const RESOLUTIONS = ['2160p', '1440p', '1080p', '720p', '576p', '480p'] as const

function resolutionBit (name: string): number {
  const words: string[] = name.toLowerCase().match(/[a-z\d]+/g) ?? []
  const exact = RESOLUTIONS.findIndex(r => words.includes(r) || (r === '1080p' && words.includes('1080i')))
  return exact >= 0 ? 1 << exact : words.includes('4k') || words.includes('uhd') ? 1 : 0
}

const bits = (values: number[]): number => values.reduce((mask, bit) => mask | bit, 0)
const group = (type: TitleType): number => type === 'movie' ? MOVIE : SERIES
const typeOf = (group: number): TitleType => group === MOVIE ? 'movie' : 'tv_show'
const idOf = (imdb: string): number => Number(imdb.slice(2))
const imdbOf = (id: number): string => `tt${String(id).padStart(7, '0')}`

interface TitleRow {
  id: number
  type: number
  year: number
  genres: number
  seeders: number
  releases: number
  runtime: number
  rating: number | null
  title: string
}

export interface TitleState {
  /** Unix seconds. */
  fetched: number
  count: number
  /** The last torrent matched to the titles; null after all were. */
  linked: number | null
}

function prepare (db: DatabaseSync) {
  return {
    known: db.prepare('SELECT t.id, t.type, t.year, t.runtime, t.votes, k.kind FROM title_keys k JOIN titles t ON t.id = k.title WHERE k.key = ?'),
    addKey: db.prepare('INSERT INTO title_keys (key, title, kind) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'),
    // A known title gets the new details and keeps its releases.
    add: db.prepare(`INSERT INTO titles (id, type, year, genres, runtime, votes, rating, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET type = excluded.type, year = excluded.year, genres = excluded.genres, runtime = excluded.runtime, votes = excluded.votes,
        rating = excluded.rating, title = excluded.title`),
    genres: db.prepare('SELECT bit, name FROM genres'),
    addGenre: db.prepare('INSERT INTO genres (bit, name) VALUES (?, ?)'),
    byId: db.prepare('SELECT * FROM titles WHERE id = ?'),
    any: db.prepare('SELECT EXISTS (SELECT 1 FROM titles WHERE releases > 0) AS found'),
    link: db.prepare('INSERT INTO title_torrents (title, torrent, seeders) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'),
    linked: db.prepare('UPDATE titles SET releases = releases + 1, seeders = max(seeders, ?), newest = max(newest, ?), resolutions = resolutions | ? WHERE id = ?'),
    assign: db.prepare('UPDATE torrents SET title = ? WHERE id = ?'),
    titleOf: db.prepare('SELECT title FROM torrents WHERE id = ?'),
    count: db.prepare('UPDATE title_torrents SET seeders = ? WHERE title = ? AND torrent = ?'),
    recount: db.prepare('UPDATE titles SET seeders = (SELECT max(seeders) FROM title_torrents WHERE title = ?1) WHERE id = ?1'),
    releases: db.prepare('SELECT torrent AS id FROM title_torrents WHERE title = ? ORDER BY seeders DESC, torrent DESC LIMIT ?'),
    state: db.prepare('SELECT fetched, count, linked FROM title_state'),
    fetched: db.prepare('INSERT INTO title_state (id, fetched, count, linked) VALUES (1, ?, (SELECT count(*) FROM titles), 0) ON CONFLICT DO UPDATE SET fetched = excluded.fetched, count = excluded.count, linked = 0'),
    setLinked: db.prepare('UPDATE title_state SET linked = ?'),
    unlinked: db.prepare(`SELECT id, name, min(size, ${Number.MAX_SAFE_INTEGER}) AS size, category, seeders, title FROM torrents WHERE id > ? ORDER BY id LIMIT ${LINK_STEP}`),
  } satisfies Record<string, StatementSync>
}

export class TitleStore {
  #db: DatabaseSync
  #sql: ReturnType<typeof prepare>
  #genres = new Map<string, number>()

  constructor (db: DatabaseSync) {
    this.#db = db
    this.#sql = prepare(db)
    this.#genres = new Map((this.#sql.genres.all() as Array<{ bit: number, name: string }>).map(g => [g.name, g.bit]))
  }

  /** Whether there is anything to browse. */
  any (): boolean {
    return !!(this.#sql.any.get() as { found: number }).found
  }

  /** Null before titles were first fetched. */
  state (): TitleState | null {
    const row = this.#sql.state.get() as unknown as TitleState | undefined
    return row ? { ...row } : null
  }

  /** Adds or refreshes titles, in the caller's transaction. */
  add (titles: ImdbTitle[]): void {
    for (const t of titles) {
      const id = idOf(t.imdb)
      this.#sql.add.run(id, group(t.type), t.year ?? 0, bits(t.genres.map(g => this.#genreBit(g))), t.runtime ?? 0, t.votes, t.rating, t.title)
      for (const { key, kind } of titleKeys(t.title, t.original, t.aliases)) this.#sql.addKey.run(key, id, kind)
    }
  }

  /** Records that all titles were added at `at`, so that `link` starts over. */
  fetched (at: number): void {
    this.#sql.fetched.run(at)
  }

  /** Finds the title of torrents that have none, for about `ms`, in the caller's transaction. Call it until `linked` is null. */
  link (ms: number): TitleState | null {
    const state = this.state()
    if (!state || state.linked === null) return state
    const until = performance.now() + ms
    let last: number | null = state.linked
    do {
      const rows = this.#sql.unlinked.all(last) as unknown as Array<{ id: number, name: string, size: number, category: number, seeders: number | null, title: number | null }>
      for (const row of rows) if (row.title === null) this.assign(row.id, row.name, row.size, row.category, row.seeders)
      last = rows.length === LINK_STEP ? rows.at(-1)!.id : null
    } while (last !== null && performance.now() < until)
    this.#sql.setLinked.run(last)
    return { ...state, linked: last }
  }

  /** Finds the title of a torrent and lists it there. `category` is its Newznab category. */
  assign (id: number, name: string, size: number, category: number, seeders: number | null): void {
    const title = this.#match(name, size, category)
    if (title === null) return
    this.#sql.assign.run(title, id)
    if (this.#sql.link.run(title, id, seeders ?? 0).changes) this.#sql.linked.run(seeders ?? 0, id, resolutionBit(name), title)
  }

  /** Follows a torrent's new seeder count. */
  counted (id: number, title: number, before: number | null, seeders: number): void {
    if ((before ?? 0) === seeders) return
    this.#sql.count.run(seeders, title, id)
    this.#sql.recount.run(title)
  }

  /** A page of titles and, for each, the ids of its most seeded releases. */
  browse ({ sort, limit, offset, ...filter }: BrowseQuery, releases: number): Array<{ title: Title, releases: number[] }> {
    const { where, values } = this.#where(filter)
    const order = sort === 'added' ? 'newest DESC' : 'seeders DESC, newest DESC'
    const rows = this.#db.prepare(`SELECT id FROM titles WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...values, limit, offset) as Array<{ id: number }>
    return rows.map(({ id }) => ({ title: this.#get(id)!, releases: this.#releases(id, releases) }))
  }

  /** How many titles each genre, year and resolution has under the other filters. */
  counts (filter: TitleFilter): TitleCounts {
    const { genres, years, resolutions } = this.#masks(filter)
    const byGenre = new Map<string, number>()
    const byYear = new Map<number, number>()
    const byResolution = RESOLUTIONS.map(() => 0)
    const names = [...this.#genres]
    // Newest first only to use an index that has all of the columns.
    const rows = this.#db.prepare('SELECT year, genres, resolutions FROM titles WHERE type = ? AND releases > 0 ORDER BY newest DESC')
    for (const row of rows.iterate(group(filter.type)) as Iterable<{ year: number, genres: number, resolutions: number }>) {
      const genre = !genres || (row.genres & genres) !== 0
      const year = !years.length || years.includes(row.year)
      const resolution = !resolutions || (row.resolutions & resolutions) !== 0
      if (year && resolution) for (const [name, bit] of names) if (row.genres & bit) byGenre.set(name, (byGenre.get(name) ?? 0) + 1)
      if (genre && resolution && row.year) byYear.set(row.year, (byYear.get(row.year) ?? 0) + 1)
      if (genre && year) RESOLUTIONS.forEach((_, i) => { if (row.resolutions & (1 << i)) byResolution[i]!++ })
    }
    return {
      genres: [...byGenre].map(([genre, count]) => ({ genre, count })).sort((a, b) => b.count - a.count),
      years: [...byYear].map(([year, count]) => ({ year, count })).sort((a, b) => b.year - a.year),
      resolutions: RESOLUTIONS.flatMap((resolution, i) => byResolution[i] ? [{ resolution, count: byResolution[i] }] : []),
    }
  }

  /** A title and the ids of its most seeded releases. */
  title (imdb: string, limit: number): { title: Title, releases: number[] } | null {
    const id = idOf(imdb)
    const title = Number.isSafeInteger(id) ? this.#get(id) : null
    return title && { title, releases: this.#releases(id, limit) }
  }

  ofTorrent (id: number): Title | null {
    const { title } = this.#sql.titleOf.get(id) as { title: number | null }
    return title === null ? null : this.#get(title)
  }

  #get (id: number): Title | null {
    const row = this.#sql.byId.get(id) as unknown as TitleRow | undefined
    return row
      ? {
          imdb: imdbOf(row.id),
          type: typeOf(row.type),
          title: row.title,
          year: row.year || null,
          rating: row.rating,
          runtime: row.runtime || null,
          genres: [...this.#genres].filter(([, bit]) => row.genres & bit).map(([name]) => name),
          seeders: row.seeders,
          releases: row.releases,
        }
      : null
  }

  #releases (title: number, limit: number): number[] {
    return this.#sql.releases.all(title, limit).map(row => (row as { id: number }).id)
  }

  #match (name: string, size: number, category: number): number | null {
    const kind = Math.floor(category / 1000) * 1000
    // Imported torrents of no known kind may be videos too; without a mark in the name they'd match any single word.
    if (kind !== MOVIE && kind !== SERIES && !(category === OTHER && calledTitle(name) !== null)) return null
    const stated = statedId(name)
    if (stated && this.#sql.byId.get(idOf(stated))) return idOf(stated)
    return matchTitle(name, size, key => (this.#sql.known.all(key) as unknown as Array<Omit<KnownTitle, 'type'> & { type: number }>)
      .map(k => ({ ...k, type: typeOf(k.type) })))
  }

  /** A genre's bit, given on first sight; 0 when all are taken. */
  #genreBit (name: string): number {
    const known = this.#genres.get(name)
    if (known) return known
    if (this.#genres.size >= MAX_GENRES) return 0
    const bit = 2 ** this.#genres.size
    this.#sql.addGenre.run(bit, name)
    this.#genres.set(name, bit)
    return bit
  }

  #masks (f: TitleFilter): { genres: number, years: number[], resolutions: number } {
    // An unknown value matches nothing, instead of everything: bit 31 is never set.
    const none = 1 << MAX_GENRES
    return {
      genres: bits(f.genres.map(name => this.#genres.get(name) ?? none)),
      years: f.years,
      resolutions: bits(f.resolutions.map(r => { const i = (RESOLUTIONS as readonly string[]).indexOf(r); return i < 0 ? none : 1 << i })),
    }
  }

  #where (filter: TitleFilter): { where: string, values: number[] } {
    const { genres, years, resolutions } = this.#masks(filter)
    const parts = ['type = ?', 'releases > 0']
    const values = [group(filter.type)]
    if (years.length) {
      parts.push(`year IN (${years.map(() => '?').join()})`)
      values.push(...years)
    }
    for (const [column, mask] of [['genres', genres], ['resolutions', resolutions]] as const) {
      if (!mask) continue
      parts.push(`${column} & ? != 0`)
      values.push(mask >>> 0)
    }
    return { where: parts.join(' AND '), values }
  }
}
