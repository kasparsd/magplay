// Films and series from IMDb's data files (https://developer.imdb.com/non-commercial-datasets/), read as they arrive.
//
// The files are for personal, non-commercial use and may not be passed on, so whoever runs this fetches their own. All
// three are in the same order, so they are read side by side and nothing but the current title is held in memory.
import { createGunzip } from 'node:zlib'
import { Readable } from 'node:stream'
import type { TitleType } from './index.ts'

export const IMDB_FILES = ['basics', 'ratings', 'akas'] as const
export type ImdbFile = typeof IMDB_FILES[number]
export const IMDB_URL = 'https://datasets.imdbws.com/'
export const imdbFile = (file: ImdbFile): string => `title.${file}.tsv.gz`

export interface ImdbTitle {
  /** Such as `tt0133093`. */
  imdb: string
  type: TitleType
  title: string
  original: string
  /** Its names elsewhere, without the two above. */
  aliases: string[]
  year: number | null
  /** Minutes. */
  runtime: number | null
  /** Out of 10. */
  rating: number | null
  votes: number
  genres: string[]
}

const TYPES: Partial<Record<string, TitleType>> = {
  movie: 'movie', tvMovie: 'movie', video: 'movie', tvSpecial: 'movie', short: 'movie', tvShort: 'movie', tvSeries: 'tv_show', tvMiniSeries: 'tv_show',
}
// IMDb lists 13 million titles. These votes keep some 400,000 that hold nearly all that is shared: see the README.
const MIN_VOTES = 25
const MIN_VOTES_NEW = 10
const MIN_VOTES_SHORT = 100

async function * linesOf (file: AsyncIterable<Uint8Array>): AsyncGenerator<string[]> {
  const gunzip = createGunzip({ chunkSize: 256 * 1024 })
  const source = Readable.from(file)
  source.on('error', error => gunzip.destroy(error))
  let rest = ''
  // Rejoins characters split between chunks.
  const decoder = new TextDecoder()
  try {
    for await (const chunk of source.pipe(gunzip)) {
      const lines = (rest + decoder.decode(chunk as Buffer, { stream: true })).split('\n')
      rest = lines.pop()!
      yield lines
    }
    if (rest) yield [rest]
  } finally {
    source.destroy()
    gunzip.destroy()
  }
}

/** Reads the rows of the ids it is asked for, which must come in the file's order. */
class Rows {
  #chunks: AsyncGenerator<string[]>
  #lines: string[] = []
  #at = 0

  constructor (file: AsyncIterable<Uint8Array>) {
    this.#chunks = linesOf(file)
  }

  async of (id: string): Promise<string[]> {
    const found: string[] = []
    const prefix = id + '\t'
    for (;;) {
      // A whole chunk before the id is passed over at once.
      if (this.#at < this.#lines.length && this.#lines.at(-1)! < id) this.#at = this.#lines.length
      for (; this.#at < this.#lines.length; this.#at++) {
        const line = this.#lines[this.#at]!
        if (line.startsWith(prefix)) found.push(line)
        // The header is after every id.
        else if (line > prefix && line.startsWith('tt')) return found
      }
      const next = await this.#chunks.next()
      if (next.done) return found
      this.#lines = next.value
      this.#at = 0
    }
  }

  async close (): Promise<void> {
    await this.#chunks.return(undefined)
  }
}

const number = (field: string | undefined): number | null => Number(field) || null

/** `year` is the current one: titles from then and the year before need fewer votes. */
export async function * readImdb (files: Record<ImdbFile, AsyncIterable<Uint8Array>>, year: number): AsyncGenerator<ImdbTitle> {
  const ratings = new Rows(files.ratings)
  const akas = new Rows(files.akas)
  try {
    for await (const lines of linesOf(files.basics)) {
      for (const line of lines) {
        const [imdb, kind, title, original, adult, start, , runtime, genres] = line.split('\t')
        const type = TYPES[kind ?? '']
        if (!type || !imdb || !title || !original || adult !== '0') continue
        const [rated] = await ratings.of(imdb)
        const [, rating, count] = rated?.split('\t') ?? []
        const votes = Number(count ?? 0)
        const least = kind === 'short' || kind === 'tvShort' ? MIN_VOTES_SHORT : Number(start) >= year - 1 ? MIN_VOTES_NEW : MIN_VOTES
        if (votes < least) continue
        const names = new Set((await akas.of(imdb)).map(row => row.split('\t')[2]!))
        names.delete(title)
        names.delete(original)
        yield {
          imdb,
          type,
          title,
          original,
          aliases: [...names],
          year: number(start),
          runtime: number(runtime),
          rating: number(rating),
          votes,
          genres: genres && genres !== '\\N' ? genres.split(',') : [],
        }
      }
    }
  } finally {
    await Promise.all([ratings.close(), akas.close()])
  }
}
