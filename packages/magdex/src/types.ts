// Types shared by the store, the crawler and the HTTP API.

/** An info hash: 40 lowercase hex characters. */
import type { TitleType } from 'title-matcher'

export type Hash = string

/** As estimated by a DHT scrape or reported by an import. */
export interface Swarm {
  seeders: number
  leechers: number
}

/** A new count. `seeders` is null when nodes know peers of the torrent and none could say how many there are. */
export type Count = Swarm | { seeders: null, leechers: number }

/** What a torrent's file list says about it. */
export interface Contents {
  videos: number
  /** Bytes of the largest video; 0 without one. */
  largestVideo: number
  subtitles: boolean
  /** Installers, scripts and other executables. */
  programs: boolean
}

export interface Torrent {
  hash: Hash
  name: string
  /** Bytes. */
  size: number
  files: number
  /** A Newznab category id at its most specific level, e.g. 5040 for TV/HD. */
  category: number
  swarm: Swarm | null
  /** Unix seconds when it was first indexed. */
  added: number
  /** Unix seconds of the last swarm count; 0 when never counted. */
  checked: number
  /** Null when the file list was never seen. */
  contents: Contents | null
  /** The full SHA-256 info hash of a torrent that only exists in BitTorrent v2, 64 hex characters; `hash` is its start.
   * Null for all others, including hybrids. */
  hashV2: string | null
}

/** A torrent to index. `paths` are the files to make searchable; only words of them are kept. */
export interface NewTorrent extends Torrent {
  paths?: string[]
}

export interface SearchQuery {
  /** Free text; every word must be in the name, or in the name and one file's path together. Empty matches everything. */
  text: string
  /** Newznab ids. A multiple of 1000 matches the whole group. Empty matches everything. */
  categories: number[]
  sort: 'seeders' | 'added'
  limit: number
  offset: number
}

export interface SearchPage {
  items: Torrent[]
  hasMore: boolean
}

export interface TorrentFile {
  path: string
  size: number
}

/** What the crawler reports. */
export type Found =
  | { type: 'torrent', hash: Hash, hashV2: string | null, name: string, files: TorrentFile[], swarm: Swarm | null }
  | { type: 'counts', hash: Hash, swarm: Count }

export const isHash = (s: string): boolean => /^[0-9a-f]{40}$/.test(s)

export const now = (): number => Math.floor(Date.now() / 1000)

export interface Title {
  /** Such as `tt0133093`. */
  imdb: string
  type: TitleType
  title: string
  year: number | null
  /** Out of 10. */
  rating: number | null
  /** Minutes. */
  runtime: number | null
  genres: string[]
  /** Of its most seeded release. */
  seeders: number
  releases: number
}

/** Values within one list widen the result: any of these genres, years or resolutions. An empty list matches everything. */
export interface TitleFilter {
  type: TitleType
  /** IMDb's names, such as `Sci-Fi`. */
  genres: string[]
  years: number[]
  /** Such as `1080p`. */
  resolutions: string[]
}

export interface BrowseQuery extends TitleFilter {
  sort: 'seeders' | 'added'
  limit: number
  offset: number
}

export interface TitlePage {
  /** Each with a few of its releases, the most seeded first. */
  items: Array<{ title: Title, top: Torrent[] }>
  hasMore: boolean
}

export interface TitleCounts {
  genres: Array<{ genre: string, count: number }>
  years: Array<{ year: number, count: number }>
  resolutions: Array<{ resolution: string, count: number }>
}
