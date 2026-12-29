// Types shared by the store, the crawler and the HTTP API.

/** An info hash: 40 lowercase hex characters. */
export type Hash = string

/** As estimated by a DHT scrape or reported by an import. */
export interface Swarm {
  seeders: number
  leechers: number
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
}

export interface SearchQuery {
  /** Free text; every word must match. Empty matches everything. */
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
  | { type: 'torrent', hash: Hash, name: string, files: TorrentFile[], swarm: Swarm | null }
  | { type: 'counts', hash: Hash, swarm: Swarm }

export const isHash = (s: string): boolean => /^[0-9a-f]{40}$/.test(s)

export const now = (): number => Math.floor(Date.now() / 1000)
