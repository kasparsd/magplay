// Types shared by the store, the crawler and the HTTP API.

/** An info hash: 40 lowercase hex characters. */
export type Hash = string

/** As estimated by a DHT scrape or reported by an import. */
export interface Swarm {
  seeders: number
  leechers: number
}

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
  | { type: 'counts', hash: Hash, swarm: Swarm }

export const isHash = (s: string): boolean => /^[0-9a-f]{40}$/.test(s)

export const now = (): number => Math.floor(Date.now() / 1000)
