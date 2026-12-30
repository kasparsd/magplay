// A read-only DHT node (BEP 43) that finds info hashes (BEP 51), then their peers (BEP 5), their
// metadata and their swarm size (BEP 33). It never answers queries, so it needs no open port or routing table.
//
// Inside, an info hash or node id is a 20 character latin1 string and an address is the number ip * 65536 + port:
// both are compact as keys of the large sets.
import { randomBytes, randomInt } from 'node:crypto'
import { createSocket } from 'node:dgram'
import type { RemoteInfo } from 'node:dgram'
import { Resolver } from 'node:dns/promises'
import { once, setMaxListeners } from 'node:events'
import { isIPv4 } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { bytes, encode, get, int, list, parse } from './bencode.ts'
import type { Value } from './bencode.ts'
import { fetchInfo } from './metadata.ts'
import type { Info, Timeouts } from './metadata.ts'
import { isHash } from './types.ts'
import type { Count, Found, Hash } from './types.ts'

const MAX_DATAGRAM = 16 << 10
/** Never reached: whatever the packet rate, 2,000 connections have at most 3,868 queries in flight (lookups, counts and sampling). */
const MAX_PENDING = 4096
/** Every node asked names up to eight more, so this fills up at any number of connections, and what doesn't fit isn't missed. */
const NODE_QUEUE = 4096
/** How near a count starts to its hash depends on how many there are, not on how many counts run. Each count reads them all. */
const SEED_NODES = 4096
const TRIED_FOR = 4 * 3600
/** Seconds that a node that didn't answer, or has no `sample_infohashes`, is left alone. */
const DULL_NODE = 600
/** Filled by what people search for, not by the crawler. */
const REFRESH_QUEUE = 1000
/**
 * Every so often one of the indexed torrents that nodes listed since is counted again. What limits this is the disk: a new count
 * rewrites a row, and often the torrent's entry in the full-text index too.
 */
const RECOUNT_EVERY_MS = 4000
/** How many of them to choose from, and at most from one node. Each costs a read. */
const SEEN_AGAIN = 20
const SEEN_AGAIN_PER_REPLY = 5
/** A day of recounts isn't repeated, also when nobody answered and the index knows of nothing. */
const RECOUNTED = 25_000
const RECOUNTED_FOR = 24 * 3600
/** Queries in flight per count, and the most one count sends. */
const ALPHA = 3
const LOOKUP_QUERIES = 24
/** The Kademlia bucket size: a count ends when this many closest nodes have been asked. */
const K = 8
const SHORTLIST = 64
const MAX_PEERS = 200
/** Peers tried for one torrent's metadata, and how many at once. */
const PEERS_PER_TORRENT = 24
const PARALLEL_PEERS = 6
/** Seconds between two connections to one IP address. A seedbox is a peer of many torrents. */
const HOST_REST = 5
/**
 * Peers at one IP address that may wait in line. Each takes a turn of a few seconds, so all of them get one within about a
 * minute, and one address, real or made up by a node, can't fill the line.
 */
const PER_HOST = 10
/** Hashes taken from one reply. Honest nodes send fewer; a full datagram of made-up ones would keep others waiting. */
const PER_REPLY = 100
const BLOOM = 256
const BOOTSTRAP = [
  'router.bittorrent.com:6881',
  'dht.transmissionbt.com:6881',
  'router.utorrent.com:6881',
  'dht.libtorrent.org:25401',
]

/** The connections that the limits below were chosen for. */
const CONNECTIONS = 60

/**
 * The limits that keep this many connections busy. They grow with the connections and never shrink: with fewer than 60, the packet rate
 * and the queues that fill up slow the rest down. The limits for each IP address aren't here, because more connections must never mean
 * more for one of them.
 */
export function limitsOf (connections: number) {
  const scaled = (limit: number): number => Math.round(limit * Math.max(connections / CONNECTIONS, 1))
  return {
    packetsPerSecond: 2.5 * connections,
    lookups: scaled(40),
    /** Nodes asked for hashes at once. */
    sampling: scaled(16),
    /** Hashes waiting for a lookup. */
    hashQueue: scaled(200),
    /** Torrents waiting for a connection or using one. When it is full, no more peers are asked for. */
    connectQueue: scaled(200),
    /** Both are filled as fast as the crawler goes, so they grow with it to remember for as long. */
    askedNodes: scaled(30_000),
    triedHashes: scaled(100_000),
  }
}

export interface CrawlerOptions {
  /** 0 = any. */
  port?: number
  /** 2.5 for each connection unless given. */
  packetsPerSecond?: number | undefined
  lookups?: number
  /** To different addresses. The other limits follow it. */
  connections?: number
  bootstrap?: string[] | undefined
  /** The hashes that are not indexed yet. */
  unknown: (hashes: Hash[]) => Promise<Hash[]>
  /** Of these indexed torrents, the one to count again, with the seeders it has now. Without it none are. */
  stalest?: ((hashes: Hash[]) => Promise<{ hash: Hash, seeders: number | null } | null>) | undefined
  /** Awaited before the crawler's slot is freed, so a slow writer slows the crawler down. */
  found: (item: Found) => Promise<void>
}

export interface CrawlerStats {
  /** UDP queries sent. */
  sent: number
  /** Replies that matched a query. */
  received: number
  /** Info hashes seen. */
  sampled: number
  /** Those that were new to us. */
  unknown: number
  /** New hashes whose peers were asked for. */
  lookups: number
  /** Those that had peers. */
  withPeers: number
  fetched: number
  /** New hashes with peers, none of which gave the metadata. */
  failed: number
  refreshed: number
  /** Listed hashes that were indexed already. The same one counts each time. */
  seenAgain: number
  /** Those of them that were counted again. */
  recounted: number
  /** Those of them that turned out to have seeders, and had none in the index. */
  revived: number
}

export interface Crawler {
  stats: Readonly<CrawlerStats>
  refresh: (hashes: Hash[]) => void
  /** Rejects if the crawler fails. */
  done: Promise<void>
  stop: () => Promise<void>
}

/** For tests only, which run their fake nodes and peers on loopback. */
export interface Testing extends Timeouts {
  loopback?: boolean
  queryMs?: number
  /** Wait before asking the bootstrap nodes again. */
  retryMs?: number
  hostRest?: number
  perHost?: number
  recountMs?: number
}

const latin1 = (data: Buffer): string => data.toString('latin1')
/**
 * 32 bits stand for a hash that was tried, or a node that was asked: a fraction of the memory. A false match only skips one, and is one
 * in 40,000 at 60 connections and one in 1,300 at 2,000.
 */
const triedKey = (hash: string): number => parseInt(hash.slice(0, 8), 16) | 0
const nodeKey = (address: number): number => Math.imul(Math.floor(address / 65536), 0x9E3779B1) ^ (address % 65536)
const host = (address: number): string => {
  const ip = Math.floor(address / 65536)
  return `${ip >>> 24}.${(ip >>> 16) & 255}.${(ip >>> 8) & 255}.${ip & 255}`
}

export function addressOf (ip: string, port: number): number {
  return ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0) * 65536 + port
}

export function isPublic (address: number): boolean {
  const ip = Math.floor(address / 65536)
  const a = ip >>> 24
  const b = (ip >>> 16) & 255
  const local = a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || a === 127 || (a === 169 && b === 254)
  const shared = a === 100 && b >= 64 && b < 128 // CGNAT, RFC 6598
  // From 224 up is multicast and reserved.
  return !(local || shared || a === 0 || a >= 224)
}

/** Whether an address learned from the network may be contacted. */
export function isUsable (address: number, loopback = false): boolean {
  return address % 65536 !== 0 && (isPublic(address) || (loopback && host(address).startsWith('127.')))
}

/**
 * A set of 32-bit integers whose entries expire, holding at most `cap`; the oldest are forgotten first. A Map takes 70 to 125 bytes an
 * entry, on the heap, where the million that 600 connections need don't fit in 96 MB. This takes 14 to 20, outside it.
 */
export class Recent {
  /** By age, as a ring. */
  readonly #keys: Int32Array
  readonly #until: Int32Array
  /** A hash table with linear probing: where a key is in the ring, plus one; 0 is empty. */
  readonly #table: Int32Array
  readonly #shift: number
  /** Random, so that nobody can make up keys that share a place. */
  readonly #factor = randomInt(2 ** 31) * 2 + 1
  #oldest = 0
  #size = 0

  constructor (cap: number) {
    const bits = Math.ceil(Math.log2(cap * 1.5))
    this.#keys = new Int32Array(cap)
    this.#until = new Int32Array(cap)
    this.#table = new Int32Array(2 ** bits)
    this.#shift = 32 - bits
  }

  get size (): number {
    return this.#size
  }

  has (key: number): boolean {
    const entry = this.#table[this.#find(key)]!
    return entry !== 0 && this.#until[entry - 1]! > performance.now() / 1000
  }

  add (key: number, seconds: number): void {
    let at = this.#find(key)
    if (!this.#table[at]) {
      let entry = this.#size
      if (entry < this.#keys.length) {
        this.#size++
      } else {
        entry = this.#oldest
        this.#oldest = (entry + 1) % this.#keys.length
        this.#forget(this.#keys[entry]!)
        at = this.#find(key)
      }
      this.#keys[entry] = key
      this.#table[at] = entry + 1
    }
    this.#until[this.#table[at]! - 1] = Math.floor(performance.now() / 1000) + seconds
  }

  #home (key: number): number {
    return Math.imul(key, this.#factor) >>> this.#shift
  }

  /** Where the key is in the table, or the empty place where it belongs. */
  #find (key: number): number {
    let at = this.#home(key)
    for (let entry; (entry = this.#table[at]!) && this.#keys[entry - 1] !== key;) at = (at + 1) & (this.#table.length - 1)
    return at
  }

  #forget (key: number): void {
    const mask = this.#table.length - 1
    let hole = this.#find(key)
    // Those behind it move up when the hole would keep them from being found.
    for (let at = (hole + 1) & mask, entry; (entry = this.#table[at]!); at = (at + 1) & mask) {
      if (((at - this.#home(this.#keys[entry - 1]!)) & mask) < ((at - hole) & mask)) continue
      this.#table[hole] = entry
      hole = at
    }
    this.#table[hole] = 0
  }
}

/**
 * Allows one connection at a time to each IP address, with a rest after it. It only holds the addresses connected to and
 * those of the last few seconds: each release drops the ones whose rest is over, so it needs no timer or limit.
 */
export class Hosts {
  readonly #busy = new Set<number>()
  /** When each may be used again. All rest equally long, so the first to finish is first. */
  readonly #resting = new Map<number, number>()
  readonly #restMs: number

  constructor (restSeconds: number) {
    this.#restMs = restSeconds * 1000
  }

  get size (): number {
    return this.#busy.size + this.#resting.size
  }

  isFree (address: number): boolean {
    const ip = Math.floor(address / 65536)
    return !this.#busy.has(ip) && (this.#resting.get(ip) ?? 0) <= performance.now()
  }

  /** The earliest that an address which isn't free can be: one in use rests first. */
  freeFrom (address: number): number {
    const ip = Math.floor(address / 65536)
    return this.#busy.has(ip) ? performance.now() + this.#restMs : this.#resting.get(ip) ?? 0
  }

  take (address: number): void {
    this.#busy.add(Math.floor(address / 65536))
  }

  release (address: number): void {
    const ip = Math.floor(address / 65536)
    const now = performance.now()
    this.#busy.delete(ip)
    for (const [rested, until] of this.#resting) {
      if (until > now) break
      this.#resting.delete(rested)
    }
    this.#resting.set(ip, now + this.#restMs)
  }
}

function semaphore (free: number) {
  const waiting: Array<() => void> = []
  return {
    async acquire (): Promise<void> {
      if (free > 0) {
        free--
        return
      }
      await new Promise<void>(resolve => waiting.push(resolve))
    },
    tryAcquire (): boolean {
      if (free === 0) return false
      free--
      return true
    },
    release (): void {
      const next = waiting.shift()
      if (next) next()
      else free++
    },
  }
}

/** Concurrent tasks, taken in the order they finish. */
function joinSet<T> () {
  const finished: Array<PromiseSettledResult<T>> = []
  let running = 0
  let wake = (): void => {}
  const settle = (result: PromiseSettledResult<T>): void => {
    running--
    finished.push(result)
    wake()
  }
  return {
    get size (): number {
      return running + finished.length
    },
    add (task: Promise<T>): void {
      running++
      task.then(
        value => settle({ status: 'fulfilled', value }),
        (reason: unknown) => settle({ status: 'rejected', reason }))
    },
    /** Undefined when nothing is left. */
    async next (): Promise<T | undefined> {
      while (!finished.length) {
        if (!running) return
        await new Promise<void>(resolve => { wake = resolve })
      }
      const result = finished.shift()!
      if (result.status === 'rejected') throw result.reason
      return result.value
    },
  }
}

interface Seed {
  id: string
  address: number
}

/**
 * `scrape` is a get_peers that asks for the swarm's size (BEP 33). libtorrent, and with it most of the network, then leaves
 * out the peers, so the two are always asked apart.
 */
type QueryName = 'find_node' | 'get_peers' | 'sample_infohashes' | 'scrape'

/** Encodes one kind of query. Only the target and transaction id differ between two, so the rest is encoded once. */
export function queryEncoder (id: Buffer, name: QueryName): (transaction: number, target: Buffer) => Buffer {
  const blank = Buffer.alloc(20)
  const ofHash = name === 'get_peers' || name === 'scrape'
  const args = ofHash ? { id, info_hash: blank, ...(name === 'scrape' && { scrape: 1 }) } : { id, target: blank }
  // `ro` marks us read-only (BEP 43).
  const template = encode({ a: args, q: name === 'scrape' ? 'get_peers' : name, ro: 1, t: Buffer.alloc(4), y: 'q' })
  const label = ofHash ? '9:info_hash20:' : '6:target20:'
  const targetAt = template.lastIndexOf(label) + label.length
  const transactionAt = template.lastIndexOf('1:t4:') + 5
  return (transaction, target) => {
    // A copy each time: a packet waits in the socket while others are encoded.
    const packet = Buffer.from(template)
    target.copy(packet, targetAt)
    packet.writeUInt32BE(transaction, transactionAt)
    return packet
  }
}

interface Query {
  to: number
  name: QueryName
  target: Buffer
  resolve: (reply: Value | undefined) => void
  reject: (reason: Error) => void
  /** Set when it is sent. */
  deadline: number
}

/** The UDP side: rate limited queries, and the replies to them. */
class Dht {
  readonly socket = createSocket('udp4')
  /** Nodes that answered lately, where lookups start. */
  readonly seeds: Seed[] = []
  #oldestSeed = 0
  readonly #encode: Record<QueryName, ReturnType<typeof queryEncoder>>
  /** Queries waiting for their turn to be sent, and those sent, by transaction id. Both are oldest first. */
  readonly #waiting: Query[] = []
  readonly #pending = new Map<number, Query>()
  #sendTimer: NodeJS.Timeout | undefined
  #expiryTimer: NodeJS.Timeout | undefined
  /** Token bucket: one packet per `gap` ms, saving up at most ten. */
  readonly #gap: number
  #nextSend = 0
  readonly #queryMs: number
  readonly #stats: CrawlerStats
  readonly #signal: AbortSignal

  constructor (stats: CrawlerStats, signal: AbortSignal, packetsPerSecond: number, queryMs: number) {
    this.#stats = stats
    this.#signal = signal
    const id = randomBytes(20)
    this.#encode = {
      find_node: queryEncoder(id, 'find_node'),
      get_peers: queryEncoder(id, 'get_peers'),
      sample_infohashes: queryEncoder(id, 'sample_infohashes'),
      scrape: queryEncoder(id, 'scrape'),
    }
    this.#gap = 1000 / Math.max(packetsPerSecond, 1)
    this.#queryMs = queryMs
    this.socket.on('error', () => {}) // Only a failed bind matters, and once() sees that.
    this.socket.on('message', (message, from) => this.#receive(message, from))
  }

  /** The reply's `r` dictionary. */
  query (to: number, name: QueryName, target: Buffer): Promise<Value | undefined> {
    return new Promise((resolve, reject) => {
      if (this.#signal.aborted) {
        reject(this.#signal.reason as Error)
        return
      }
      this.#waiting.push({ to, name, target, resolve, reject, deadline: 0 })
      if (!this.#sendTimer) this.#sendDue()
    })
  }

  /** Sends the waiting queries whose turn has come. One timer wakes it for the next, however many wait. */
  #sendDue (): void {
    this.#sendTimer = undefined
    while (this.#waiting.length) {
      const query = this.#waiting[0]!
      if (this.#pending.size >= MAX_PENDING) {
        this.#waiting.shift()
        query.resolve(undefined)
        continue
      }
      const now = performance.now()
      // Turns are fixed points in time, so a late timer doesn't lower the rate.
      const at = Math.max(this.#nextSend, now - this.#gap * 10)
      if (at > now) {
        this.#sendTimer = setTimeout(() => this.#sendDue(), at - now)
        return
      }
      this.#nextSend = at + this.#gap
      this.#waiting.shift()
      this.#send(query, now)
    }
  }

  #send (query: Query, now: number): void {
    let transaction: number
    do transaction = randomInt(2 ** 32)
    while (this.#pending.has(transaction))
    query.deadline = now + this.#queryMs
    this.#pending.set(transaction, query)
    this.#expiryTimer ??= setTimeout(() => this.#expire(), this.#queryMs)
    this.socket.send(this.#encode[query.name](transaction, query.target), query.to % 65536, host(query.to), error => {
      if (!error) this.#stats.sent++
      else if (this.#pending.delete(transaction)) query.resolve(undefined)
    })
  }

  /** Gives up on the queries out of time. All get the same time, so the oldest are first and one timer does. */
  #expire (): void {
    this.#expiryTimer = undefined
    const now = performance.now()
    for (const [transaction, query] of this.#pending) {
      if (query.deadline > now) {
        this.#expiryTimer = setTimeout(() => this.#expire(), query.deadline - now)
        return
      }
      this.#pending.delete(transaction)
      query.resolve(undefined)
    }
  }

  /** Remembers who answered, and returns the reply's `r`. */
  #accept (message: Value, address: number): Value | undefined {
    const reply = get(message, 'r')
    const id = bytes(get(reply, 'id'))
    if (id?.length !== 20) return
    const seed = { id: latin1(id), address }
    if (this.seeds.length < SEED_NODES) {
      this.seeds.push(seed)
    } else {
      this.seeds[this.#oldestSeed] = seed
      this.#oldestSeed = (this.#oldestSeed + 1) % SEED_NODES
    }
    return reply
  }

  /**
   * Hands each reply to the query waiting for it. The transaction id must come back from the address it was sent to,
   * so replies are hard to forge. Queries from others are ignored.
   */
  #receive (data: Buffer, from: RemoteInfo): void {
    if (data.length > MAX_DATAGRAM) return
    const message = parse(data)
    if (!message || bytes(get(message, 'y'))?.toString('latin1') !== 'r') return
    const transaction = bytes(get(message, 't'))
    if (transaction?.length !== 4) return
    const key = transaction.readUInt32BE()
    const query = this.#pending.get(key)
    if (query?.to !== addressOf(from.address, from.port)) return
    this.#stats.received++
    this.#pending.delete(key)
    query.resolve(this.#accept(message, query.to))
  }

  /** For after the signal has aborted. */
  async close (): Promise<void> {
    clearTimeout(this.#sendTimer)
    clearTimeout(this.#expiryTimer)
    for (const { reject } of [...this.#waiting, ...this.#pending.values()]) reject(this.#signal.reason as Error)
    this.#waiting.length = 0
    this.#pending.clear()
    await new Promise<void>(resolve => this.socket.close(() => resolve()))
  }
}

/** The contactable nodes of a reply (BEP 5 compact node info). */
function * nodes (reply: Value, loopback: boolean): Generator<Seed> {
  const compact = bytes(get(reply, 'nodes'))
  if (!compact) return
  for (let at = 0; at + 26 <= compact.length; at += 26) {
    const address = compact.readUIntBE(at + 20, 6)
    if (isUsable(address, loopback)) yield { id: compact.toString('latin1', at, at + 20), address }
  }
}

/** The BEP 33 size estimate of a filter with m = 2048 bits and k = 2. */
export function estimate (filter: Uint8Array): number {
  const m = BLOOM * 8
  let ones = 0
  for (let byte of filter) {
    for (; byte; byte &= byte - 1) ones++
  }
  // A full filter would give infinity.
  const zeros = Math.max(m - ones, 1)
  // + 0 turns -0 into 0.
  return Math.round(Math.log(zeros / m) / (2 * Math.log(1 - 1 / m))) + 0
}

/** The first 48 bits of the distance: enough to pick among thousands of seeds without allocating. */
export function nearness (id: string, hash: string): number {
  let out = 0
  for (let i = 0; i < 6; i++) out = out * 256 + (id.charCodeAt(i) ^ hash.charCodeAt(i))
  return out
}

interface Near {
  id: string
  near: number
}

/** Orders two ids by their XOR distance to `hash`. The rest of the ids only counts when the first 48 bits tie. */
export function compareDistance (a: Near, b: Near, hash: string): number {
  if (a.near !== b.near) return a.near - b.near
  for (let i = 6; i < 20; i++) {
    const at = hash.charCodeAt(i)
    const difference = (a.id.charCodeAt(i) ^ at) - (b.id.charCodeAt(i) ^ at)
    if (difference) return difference
  }
  return 0
}

function closest (seeds: Seed[], hash: string): Seed[] {
  const best: Array<{ seed: Seed, near: number }> = []
  for (const seed of seeds) {
    const near = nearness(seed.id, hash)
    if (best.length === K && near >= best[K - 1]!.near) continue
    if (best.some(other => other.seed.address === seed.address)) continue
    const at = best.findIndex(other => other.near > near)
    best.splice(at < 0 ? best.length : at, 0, { seed, near })
    if (best.length > K) best.pop()
  }
  return best.map(({ seed }) => seed)
}

/** A torrent whose peers are known, waiting for a connection. */
interface Waiting {
  hash: string
  source: Seed
  /** Those not tried yet. */
  peers: number[]
  /** None of them can be contacted earlier, so there is no need to look. */
  notBefore: number
}

interface Candidate extends Near {
  address: number
  asked: boolean
}

/** The peers of a get_peers reply. */
function peersOf (reply: Value, loopback: boolean): Set<number> {
  const peers = new Set<number>()
  for (const value of list(get(reply, 'values')) ?? []) {
    const compact = bytes(value)
    if (compact?.length !== 6 || peers.size >= MAX_PEERS) continue
    const address = compact.readUIntBE(0, 6)
    if (isUsable(address, loopback)) peers.add(address)
  }
  return peers
}

/** The OR of every BEP 33 filter seen: seeds (BFsd) and peers (BFpe). */
interface Filters {
  seeds: Buffer
  peers: Buffer
}

function merge (filters: Filters | undefined, reply: Value): Filters | undefined {
  const replied = [bytes(get(reply, 'BFsd')), bytes(get(reply, 'BFpe'))]
    // A full filter says nothing: it would count as 7806, and hide what other nodes know.
    .map(filter => filter?.length === BLOOM && filter.some(byte => byte !== 0xff) ? filter : undefined)
  if (!replied[0] && !replied[1]) return filters
  filters ??= { seeds: Buffer.alloc(BLOOM), peers: Buffer.alloc(BLOOM) }
  for (const [into, from] of [[filters.seeds, replied[0]], [filters.peers, replied[1]]] as const) {
    if (from) for (let i = 0; i < BLOOM; i++) into[i]! |= from[i]!
  }
  return filters
}

export function startCrawler (options: CrawlerOptions, testing: Testing = {}): Crawler {
  const { connections = CONNECTIONS } = options
  const limits = limitsOf(connections)
  const {
    port = 0, packetsPerSecond = limits.packetsPerSecond, lookups = limits.lookups, bootstrap = BOOTSTRAP, unknown, stalest, found,
  } = options
  const { loopback = false, queryMs = 3000, retryMs = 10_000, hostRest = HOST_REST, perHost = PER_HOST, recountMs = RECOUNT_EVERY_MS } = testing
  const stats: CrawlerStats = {
    sent: 0, received: 0, sampled: 0, unknown: 0, lookups: 0, withPeers: 0, fetched: 0, failed: 0, refreshed: 0, seenAgain: 0, recounted: 0, revived: 0,
  }
  const abort = new AbortController()
  const { signal } = abort
  setMaxListeners(0, signal) // One per sleeping query.
  let settled = (_error?: unknown): void => {}
  const done = new Promise<void>((resolve, reject) => {
    settled = error => error === undefined ? resolve() : reject(error instanceof Error ? error : new Error('crawler failed', { cause: error }))
  })
  done.catch(() => {}) // It may fail before anyone listens
  const dht = new Dht(stats, signal, packetsPerSecond, queryMs)
  let stopping: Promise<void> | undefined

  const stop = (): Promise<void> => {
    if (!stopping) {
      abort.abort()
      settled()
      stopping = dht.close()
    }
    return stopping
  }
  /** Every background task goes through here, so no rejection is left unhandled. */
  const spawn = (task: Promise<unknown>): void => {
    task.catch((error: unknown) => {
      if (signal.aborted) return
      settled(error)
      stop().catch(() => {})
    })
  }

  const lookupSlots = semaphore(Math.max(lookups, 1))
  // Counts have slots of their own: one search can ask for a hundred, which would otherwise hold up new hashes.
  const countSlots = semaphore(Math.ceil(Math.max(lookups, 1) / 2))
  const connectionSlots = semaphore(Math.max(connections, 1))
  const hosts = new Hosts(hostRest)
  const samples: Array<{ hash: string, source: Seed }> = []
  const sampleRoom = semaphore(limits.hashQueue)
  const sampleReady = semaphore(0)
  const refreshes = new Set<Hash>()
  /** Indexed torrents that were just listed, the newest last. */
  let seenAgain: Hash[] = []
  const waiting: Waiting[] = []
  /** How many of their peers are at each IP address. Counting them again for each torrent that joins takes 1.7 ms at 2,000 connections. */
  const inLine = new Map<number, number>()
  const waitingRoom = semaphore(limits.connectQueue)
  let wakeConnect = (): void => {}
  signal.addEventListener('abort', () => wakeConnect(), { once: true })
  /** Torrents that were fetched and wait for a count slot, each with the function that hands it over. */
  const uncounted: Array<() => void> = []
  /** One for each of `uncounted` and `refreshes`. */
  const countReady = semaphore(0)

  /** Asks the nodes closest to the hash, where its peers announce themselves. One node alone knows few of them. */
  async function count (hash: string, source?: Seed): Promise<Count | null> {
    // Right after the start no node has answered yet.
    if (!source) {
      for (let i = 0; i < 20 && !dht.seeds.length; i++) await sleep(Math.min(500, retryMs), undefined, { signal })
    }
    const shortlist: Candidate[] = []
    const known = new Set<number>()
    const consider = ({ id, address }: Seed): Candidate => {
      known.add(address)
      const candidate = { id, near: nearness(id, hash), address, asked: false }
      let at = 0
      let order = -1
      while (at < shortlist.length && (order = compareDistance(shortlist[at]!, candidate, hash)) < 0) at++
      // The same id again takes the place of the first.
      shortlist.splice(at, order === 0 ? 1 : 0, candidate)
      return candidate
    }
    for (const seed of closest(dht.seeds, hash)) consider(seed)
    // The node that listed the hash is asked first, wherever it lies.
    let first = source && consider(source)

    let filters: Filters | undefined
    // Nodes that don't know BEP 33 answer with peers, which says that somebody is there.
    const peers = new Set<number>()
    const queries = joinSet<{ candidate: Candidate, reply: Value | undefined }>()
    const target = Buffer.from(hash, 'latin1')
    let sent = 0
    for (;;) {
      while (queries.size < ALPHA && sent < LOOKUP_QUERIES) {
        const next = first && shortlist.includes(first) ? first : shortlist.slice(0, K).find(candidate => !candidate.asked)
        first = undefined
        if (!next) break
        next.asked = true
        sent++
        queries.add(dht.query(next.address, 'scrape', target).then(reply => ({ candidate: next, reply })))
      }
      const finished = await queries.next()
      if (!finished) break
      const { candidate, reply } = finished
      if (!reply) {
        // A dead node must not count among the K closest.
        const at = shortlist.indexOf(candidate)
        if (at >= 0) shortlist.splice(at, 1)
        continue
      }
      filters = merge(filters, reply)
      for (const address of peersOf(reply, loopback)) peers.add(Math.floor(address / 65536))
      for (const node of nodes(reply, loopback)) {
        if (known.size < 4 * SHORTLIST && !known.has(node.address)) consider(node)
      }
      shortlist.length = Math.min(shortlist.length, SHORTLIST)
    }
    signal.throwIfAborted()
    if (filters) return { seeders: estimate(filters.seeds), leechers: estimate(filters.peers) }
    return peers.size ? { seeders: null, leechers: peers.size } : null
  }

  /**
   * The metadata from the first of the peers that has it. Takes those it tried out of `peers`: what is left is at addresses
   * that are in use or resting.
   */
  async function getInfo (hash: Buffer, peers: number[]): Promise<Info | undefined> {
    const cancel = new AbortController()
    const stopAll = (): void => cancel.abort()
    signal.addEventListener('abort', stopAll, { once: true })
    const attempts = joinSet<Info | undefined>()
    let ownInUse = false
    try {
      for (;;) {
        while (attempts.size < PARALLEL_PEERS) {
          const at = peers.findIndex(address => hosts.isFree(address))
          if (at < 0) break
          // One attempt uses the torrent's own connection; more run only if others are spare.
          const extra = ownInUse
          if (extra && !connectionSlots.tryAcquire()) break
          ownInUse = true
          const [address] = peers.splice(at, 1) as [number]
          hosts.take(address)
          attempts.add(fetchInfo({ host: host(address), port: address % 65536 }, hash, cancel.signal, testing).finally(() => {
            hosts.release(address)
            if (extra) connectionSlots.release()
            else ownInUse = false
          }))
        }
        if (!attempts.size) return
        const info = await attempts.next()
        if (info) return info
      }
    } finally {
      signal.removeEventListener('abort', stopAll)
      cancel.abort() // the slower peers
    }
  }

  /** Those of the peers that may join the line: the first ones at addresses that few in it are waiting for. */
  function admitted (peers: number[]): number[] {
    const counts = new Map<number, number>()
    const out: number[] = []
    for (const address of peers) {
      if (out.length === PEERS_PER_TORRENT) break
      const ip = Math.floor(address / 65536)
      const count = (counts.get(ip) ?? inLine.get(ip) ?? 0) + 1
      counts.set(ip, count)
      if (count <= perHost) out.push(address)
    }
    return out
  }

  function joinLine (torrent: Waiting): void {
    waiting.push(torrent)
    for (const address of torrent.peers) {
      const ip = Math.floor(address / 65536)
      inLine.set(ip, (inLine.get(ip) ?? 0) + 1)
    }
    wakeConnect()
  }

  function leaveLine (at: number): Waiting {
    const [torrent] = waiting.splice(at, 1) as [Waiting]
    for (const address of torrent.peers) {
      const ip = Math.floor(address / 65536)
      const left = inLine.get(ip)! - 1
      if (left) inLine.set(ip, left)
      else inLine.delete(ip)
    }
    return torrent
  }

  /**
   * Only the node that listed the hash is asked for peers. A search of the network finds more of them, but there are always
   * more hashes than can be fetched, and the next one is cheaper.
   */
  async function askForPeers (hash: string, source: Seed): Promise<void> {
    try {
      const reply = await dht.query(source.address, 'get_peers', Buffer.from(hash, 'latin1'))
      stats.lookups++
      const peers = reply ? [...peersOf(reply, loopback)] : []
      if (!peers.length) return
      stats.withPeers++
      for (let i = peers.length - 1; i > 0; i--) {
        const j = randomInt(i + 1)
        ;[peers[i], peers[j]] = [peers[j]!, peers[i]!]
      }
      await waitingRoom.acquire()
      const admittedPeers = admitted(peers)
      if (!admittedPeers.length) {
        waitingRoom.release()
        stats.failed++
        return
      }
      joinLine({ hash, source, peers: admittedPeers, notBefore: 0 })
    } finally {
      lookupSlots.release()
    }
  }

  /** The first in line with a peer that may be contacted now. */
  async function nextWaiting (): Promise<Waiting> {
    for (;;) {
      signal.throwIfAborted()
      const now = performance.now()
      const at = waiting.findIndex(torrent => {
        if (torrent.notBefore > now) return false
        if (torrent.peers.some(address => hosts.isFree(address))) return true
        torrent.notBefore = torrent.peers.reduce((first, address) => Math.min(first, hosts.freeFrom(address)), Infinity)
        return false
      })
      if (at >= 0) return leaveLine(at)
      // Nothing tells when an address has rested.
      let timer: NodeJS.Timeout | undefined
      await new Promise<void>(resolve => {
        wakeConnect = resolve
        if (waiting.length) timer = setTimeout(resolve, Math.min(500, retryMs))
      })
      clearTimeout(timer)
    }
  }

  /** Holds its connection slot until the torrent has a count slot, and that until its report is taken. */
  async function fetchAndCount (torrent: Waiting): Promise<void> {
    const { hash, source, peers } = torrent
    let slot = connectionSlots
    let goesBack = false
    try {
      const info = await getInfo(Buffer.from(hash, 'latin1'), peers)
      signal.throwIfAborted()
      if (!info) {
        goesBack = peers.length > 0
        if (goesBack) {
          joinLine(torrent)
        } else {
          stats.failed++
        }
        return
      }
      stats.fetched++
      if (info.private) return
      await new Promise<void>(resolve => {
        uncounted.push(resolve)
        countReady.release()
      })
      connectionSlots.release()
      slot = countSlots
      const swarm = await count(hash, source)
      await found({ type: 'torrent', hash: info.hash, hashV2: info.hashV2, name: info.name, files: info.files, swarm: swarm?.seeders == null ? null : swarm })
    } finally {
      slot.release()
      if (!goesBack) waitingRoom.release()
    }
  }

  /** Needs a count slot, which it frees. */
  async function recount (hash: Hash): Promise<Count | null> {
    try {
      const swarm = await count(latin1(Buffer.from(hash, 'hex')))
      if (swarm) await found({ type: 'counts', hash, swarm })
      return swarm
    } finally {
      countSlots.release()
    }
  }

  async function refreshOne (hash: Hash): Promise<void> {
    if (await recount(hash)) stats.refreshed++
  }

  async function recountSeen (hash: Hash, before: number | null): Promise<void> {
    const swarm = await recount(hash)
    if (!swarm) return
    stats.recounted++
    if (!before && swarm.seeders) stats.revived++
  }

  /**
   * A listed torrent was announced in the last hours, so it is worth counting again when its count is old. How many seeders it
   * has takes a full count: the node that listed it knows a small part of them.
   */
  async function recountSeenAgain (choose: NonNullable<CrawlerOptions['stalest']>): Promise<void> {
    const recounted = new Recent(RECOUNTED)
    for (;;) {
      await sleep(recountMs, undefined, { signal })
      const hashes = seenAgain.filter(hash => !recounted.has(triedKey(hash)))
      seenAgain = []
      // New torrents and those that somebody searched for go first.
      if (!hashes.length || uncounted.length || refreshes.size) continue
      const chosen = await choose(hashes)
      signal.throwIfAborted()
      if (!chosen || !countSlots.tryAcquire()) continue
      recounted.add(triedKey(chosen.hash), RECOUNTED_FOR)
      spawn(recountSeen(chosen.hash, chosen.seeders))
    }
  }

  /** Configured addresses, so they are contacted even when they would not pass `isUsable`. */
  async function findBootstrapNodes (resolver: Resolver): Promise<Seed[]> {
    const out: Seed[] = []
    for (const entry of bootstrap) {
      const colon = entry.lastIndexOf(':')
      const name = entry.slice(0, colon)
      const port = Number(entry.slice(colon + 1))
      if (colon < 0 || !Number.isInteger(port) || port < 1 || port > 65535) continue
      const ip = isIPv4(name) ? name : (await resolver.resolve4(name).catch(() => []))[0]
      signal.throwIfAborted()
      if (!ip) continue
      const reply = await dht.query(addressOf(ip, port), 'find_node', randomBytes(20))
      if (reply) out.push(...nodes(reply, loopback))
    }
    return out
  }

  /** Walks the DHT asking nodes for the hashes they store (BEP 51). It only goes as fast as lookups take hashes. */
  async function discover (): Promise<void> {
    const queue: number[] = []
    const queued = new Set<number>()
    const asked = new Recent(limits.askedNodes)
    const tried = new Recent(limits.triedHashes)
    const queries = joinSet<{ address: number, reply: Value | undefined }>()
    const resolver = new Resolver({ timeout: queryMs, tries: 2 })
    signal.addEventListener('abort', () => resolver.cancel(), { once: true })
    const push = (address: number): void => {
      if (queue.length >= NODE_QUEUE || asked.has(nodeKey(address)) || queued.has(address)) return
      queued.add(address)
      queue.push(address)
    }
    for (;;) {
      while (queries.size < limits.sampling && queue.length) {
        const address = queue.shift()!
        queued.delete(address)
        asked.add(nodeKey(address), DULL_NODE)
        queries.add(dht.query(address, 'sample_infohashes', randomBytes(20)).then(reply => ({ address, reply })))
      }
      const finished = await queries.next()
      signal.throwIfAborted()
      if (!finished) {
        for (const node of await findBootstrapNodes(resolver)) push(node.address)
        if (!queue.length) await sleep(retryMs, undefined, { signal })
        continue
      }
      const { address, reply } = finished
      if (!reply) continue
      const sampled = bytes(get(reply, 'samples'))
      // BEP 51 allows 0 to 6 hours.
      if (sampled) asked.add(nodeKey(address), Math.min(Math.max(int(get(reply, 'interval')) ?? 60, 10), 21_600))
      for (const node of nodes(reply, loopback)) push(node.address)
      if (!sampled) continue
      const source = { id: latin1(bytes(get(reply, 'id'))!), address }
      const fresh: Hash[] = []
      for (let at = 0; at + 20 <= sampled.length; at += 20) {
        stats.sampled++
        if (!tried.has(sampled.readInt32BE(at))) fresh.push(sampled.toString('hex', at, at + 20))
      }
      if (!fresh.length) continue
      fresh.length = Math.min(fresh.length, PER_REPLY)
      const added = await unknown(fresh)
      signal.throwIfAborted()
      if (added.length < fresh.length) {
        const known = fresh.filter(hash => !added.includes(hash))
        stats.seenAgain += known.length
        seenAgain = [...seenAgain, ...known.slice(0, SEEN_AGAIN_PER_REPLY)].slice(-SEEN_AGAIN)
      }
      for (const hex of added) {
        const key = triedKey(hex)
        if (tried.has(key)) continue
        tried.add(key, TRIED_FOR)
        stats.unknown++
        await sampleRoom.acquire()
        samples.push({ hash: latin1(Buffer.from(hex, 'hex')), source })
        sampleReady.release()
      }
    }
  }

  async function dispatch (): Promise<void> {
    for (;;) {
      await lookupSlots.acquire()
      await sampleReady.acquire()
      signal.throwIfAborted()
      const { hash, source } = samples.shift()!
      sampleRoom.release()
      spawn(askForPeers(hash, source))
    }
  }

  async function connect (): Promise<void> {
    for (;;) {
      await connectionSlots.acquire()
      spawn(fetchAndCount(await nextWaiting()))
    }
  }

  /** New torrents and refreshes take turns, so neither holds up the other. */
  async function giveCountSlots (): Promise<void> {
    for (let newTorrent = true; ; newTorrent = !newTorrent) {
      await countReady.acquire()
      await countSlots.acquire()
      signal.throwIfAborted()
      const handOver = newTorrent || !refreshes.size ? uncounted.shift() : undefined
      if (handOver) {
        handOver()
        continue
      }
      const [hash] = refreshes
      refreshes.delete(hash!)
      spawn(refreshOne(hash!))
    }
  }

  spawn((async () => {
    dht.socket.bind(port)
    await once(dht.socket, 'listening', { signal })
    spawn(discover())
    spawn(dispatch())
    spawn(connect())
    spawn(giveCountSlots())
    if (stalest) spawn(recountSeenAgain(stalest))
  })())

  return {
    stats,
    refresh (hashes) {
      for (const hash of hashes) {
        if (signal.aborted || refreshes.size >= REFRESH_QUEUE) return
        if (refreshes.has(hash) || !isHash(hash)) continue
        refreshes.add(hash)
        countReady.release()
      }
    },
    done,
    stop,
  }
}
