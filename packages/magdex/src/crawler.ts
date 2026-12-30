// A read-only DHT node (BEP 43) that finds info hashes (BEP 51), then their peers and swarm size (BEP 5, BEP 33),
// then their metadata. It never answers queries, so it needs no open port or routing table.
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
import type { Found, Hash, Swarm } from './types.ts'

const MAX_DATAGRAM = 16 << 10
const MAX_PENDING = 4096
const NODE_QUEUE = 4096
const SEED_NODES = 4096
const ASKED_NODES = 30_000
const TRIED_HASHES = 100_000
const TRIED_FOR = 4 * 3600
/** Seconds that a node that didn't answer, or has no `sample_infohashes`, is left alone. */
const DULL_NODE = 600
const SAMPLING = 16
const HASH_QUEUE = 200
const REFRESH_QUEUE = 1000
/** get_peers queries in flight per lookup, and the most one lookup sends. */
const ALPHA = 3
const LOOKUP_QUERIES = 24
/** The Kademlia bucket size: a lookup ends when this many closest nodes have been asked. */
const K = 8
const SHORTLIST = 64
const MAX_PEERS = 200
/** Peers tried for one torrent's metadata, and how many at once. */
const PEERS_PER_TORRENT = 24
const PARALLEL_PEERS = 6
const BLOOM = 256
const BOOTSTRAP = [
  'router.bittorrent.com:6881',
  'dht.transmissionbt.com:6881',
  'router.utorrent.com:6881',
  'dht.libtorrent.org:25401',
]

export interface CrawlerOptions {
  /** 0 = any. */
  port?: number
  packetsPerSecond?: number
  lookups?: number
  connections?: number
  bootstrap?: string[]
  /** The hashes that are not indexed yet. */
  unknown: (hashes: Hash[]) => Promise<Hash[]>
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
  /** get_peers lookups finished. */
  lookups: number
  /** New hashes whose lookup found peers. */
  withPeers: number
  fetched: number
  /** New hashes with peers, none of which gave the metadata. */
  failed: number
  refreshed: number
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
  /** A lookup ends this long after its first peers. */
  graceMs?: number
  /** Wait before asking the bootstrap nodes again. */
  retryMs?: number
}

const latin1 = (data: Buffer): string => data.toString('latin1')
/** 32 bits stand for a hash that was tried: a fraction of the memory of the string, and a false match is one in 40,000 at worst. */
const triedKey = (hash: string): number => parseInt(hash.slice(0, 8), 16) | 0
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

/** A set whose entries expire, holding at most `cap`; the oldest are forgotten first. */
export class Recent<K> {
  readonly #until = new Map<K, number>()
  readonly #order: K[] = []
  readonly #cap: number
  #oldest = 0

  constructor (cap: number) {
    this.#cap = cap
  }

  get size (): number {
    return this.#until.size
  }

  has (key: K): boolean {
    const until = this.#until.get(key)
    return until !== undefined && until > performance.now() / 1000
  }

  add (key: K, seconds: number): void {
    if (!this.#until.has(key)) {
      if (this.#order.length < this.#cap) {
        this.#order.push(key)
      } else {
        this.#until.delete(this.#order[this.#oldest]!)
        this.#order[this.#oldest] = key
        this.#oldest = (this.#oldest + 1) % this.#cap
      }
    }
    // Whole seconds are small integers, which the map holds without a heap number each.
    this.#until.set(key, Math.floor(performance.now() / 1000) + seconds)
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
    /** Undefined when nothing is left, or `until` (on the performance clock) has passed. */
    async next (until?: number): Promise<T | undefined> {
      while (!finished.length) {
        const left = until === undefined ? undefined : until - performance.now()
        if (!running || (left !== undefined && left <= 0)) return
        await new Promise<void>(resolve => {
          const timer = left === undefined ? undefined : setTimeout(resolve, left)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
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

type QueryName = 'find_node' | 'get_peers' | 'sample_infohashes'

/** Encodes one kind of query. Only the target and transaction id differ between two, so the rest is encoded once. */
export function queryEncoder (id: Buffer, name: QueryName): (transaction: number, target: Buffer) => Buffer {
  const blank = Buffer.alloc(20)
  const args = name === 'get_peers' ? { id, info_hash: blank, scrape: 1 } : { id, target: blank }
  // `ro` marks us read-only (BEP 43).
  const template = encode({ a: args, q: name, ro: 1, t: Buffer.alloc(4), y: 'q' })
  const label = name === 'get_peers' ? '9:info_hash20:' : '6:target20:'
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
  over: { value: boolean } | undefined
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
    }
    this.#gap = 1000 / Math.max(packetsPerSecond, 1)
    this.#queryMs = queryMs
    this.socket.on('error', () => {}) // Only a failed bind matters, and once() sees that.
    this.socket.on('message', (message, from) => this.#receive(message, from))
  }

  /** The reply's `r` dictionary. `over` tells that nobody waits for the answer any more. */
  query (to: number, name: QueryName, target: Buffer, over?: { value: boolean }): Promise<Value | undefined> {
    return new Promise((resolve, reject) => {
      if (this.#signal.aborted) {
        reject(this.#signal.reason as Error)
        return
      }
      this.#waiting.push({ to, name, target, over, resolve, reject, deadline: 0 })
      if (!this.#sendTimer) this.#sendDue()
    })
  }

  /** Sends the waiting queries whose turn has come. One timer wakes it for the next, however many wait. */
  #sendDue (): void {
    this.#sendTimer = undefined
    while (this.#waiting.length) {
      const query = this.#waiting[0]!
      if (query.over?.value || this.#pending.size >= MAX_PENDING) {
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

interface Candidate extends Near {
  address: number
  asked: boolean
}

interface Peers {
  peers: Set<number>
  /** The OR of every BEP 33 filter seen: seeds (BFsd) and peers (BFpe). */
  filters: { seeds: Buffer, peers: Buffer } | null
}

const swarmOf = ({ filters }: Peers): Swarm | null =>
  filters && { seeders: estimate(filters.seeds), leechers: estimate(filters.peers) }

function addReply (result: Peers, reply: Value, loopback: boolean): void {
  for (const value of list(get(reply, 'values')) ?? []) {
    const compact = bytes(value)
    if (compact?.length !== 6 || result.peers.size >= MAX_PEERS) continue
    const address = compact.readUIntBE(0, 6)
    if (isUsable(address, loopback)) result.peers.add(address)
  }
  const replied = [bytes(get(reply, 'BFsd')), bytes(get(reply, 'BFpe'))]
    .map(filter => filter?.length === BLOOM ? filter : undefined)
  if (!replied[0] && !replied[1]) return
  result.filters ??= { seeds: Buffer.alloc(BLOOM), peers: Buffer.alloc(BLOOM) }
  for (const [into, from] of [[result.filters.seeds, replied[0]], [result.filters.peers, replied[1]]] as const) {
    if (from) for (let i = 0; i < BLOOM; i++) into[i]! |= from[i]!
  }
}

export function startCrawler (options: CrawlerOptions, testing: Testing = {}): Crawler {
  const {
    port = 0, packetsPerSecond = 150, lookups = 40, connections = 60, bootstrap = BOOTSTRAP, unknown, found,
  } = options
  const { loopback = false, queryMs = 3000, graceMs = 2000, retryMs = 10_000 } = testing
  const stats: CrawlerStats = {
    sent: 0, received: 0, sampled: 0, unknown: 0, lookups: 0, withPeers: 0, fetched: 0, failed: 0, refreshed: 0,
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
  // Refreshes have lookups of their own: one search can ask for a hundred, which would otherwise hold up new hashes
  // for minutes.
  const refreshSlots = semaphore(Math.ceil(Math.max(lookups, 1) / 4))
  const connectionSlots = semaphore(Math.max(connections, 1))
  const samples: Array<{ hash: string, source: Seed }> = []
  const sampleRoom = semaphore(HASH_QUEUE)
  const sampleReady = semaphore(0)
  const refreshes = new Set<Hash>()
  const refreshReady = semaphore(0)

  async function getPeers (hash: string, source?: Seed): Promise<Peers> {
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

    const result: Peers = { peers: new Set(), filters: null }
    const queries = joinSet<{ candidate: Candidate, reply: Value | undefined }>()
    const over = { value: false }
    const target = Buffer.from(hash, 'latin1')
    let sent = 0
    let deadline: number | undefined
    for (;;) {
      while (queries.size < ALPHA && sent < LOOKUP_QUERIES) {
        const next = first && shortlist.includes(first) ? first : shortlist.slice(0, K).find(candidate => !candidate.asked)
        first = undefined
        if (!next) break
        next.asked = true
        sent++
        queries.add(dht.query(next.address, 'get_peers', target, over).then(reply => ({ candidate: next, reply })))
      }
      // Waiting out dead nodes holds a lookup slot for longer than the late replies are worth.
      const finished = await queries.next(deadline)
      if (!finished) break
      const { candidate, reply } = finished
      if (!reply) {
        // A dead node must not count among the K closest.
        const at = shortlist.indexOf(candidate)
        if (at >= 0) shortlist.splice(at, 1)
        continue
      }
      addReply(result, reply, loopback)
      if (result.peers.size) deadline ??= performance.now() + graceMs
      for (const node of nodes(reply, loopback)) {
        if (known.size < 4 * SHORTLIST && !known.has(node.address)) consider(node)
      }
      shortlist.length = Math.min(shortlist.length, SHORTLIST)
    }
    over.value = true
    signal.throwIfAborted()
    stats.lookups++
    return result
  }

  /** The metadata from the first of the peers that has it. */
  async function getInfo (hash: Buffer, peers: number[]): Promise<Info | undefined> {
    const cancel = new AbortController()
    const stopAll = (): void => cancel.abort()
    signal.addEventListener('abort', stopAll, { once: true })
    const attempts = joinSet<Info | undefined>()
    try {
      let next = 0
      for (;;) {
        while (attempts.size < PARALLEL_PEERS && next < peers.length) {
          // The first attempt uses the torrent's own connection; more run only if others are spare.
          const extra = attempts.size > 0
          if (extra && !connectionSlots.tryAcquire()) break
          const address = peers[next++]!
          const attempt = fetchInfo({ host: host(address), port: address % 65536 }, hash, cancel.signal, testing)
          attempts.add(extra ? attempt.finally(() => connectionSlots.release()) : attempt)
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

  /** Holds a lookup slot until this torrent has its own connection, which it keeps until the report is taken. */
  async function index (hash: string, source: Seed): Promise<void> {
    let looking = true
    try {
      const result = await getPeers(hash, source)
      if (!result.peers.size) return
      stats.withPeers++
      const peers = [...result.peers]
      for (let i = peers.length - 1; i > 0; i--) {
        const j = randomInt(i + 1)
        ;[peers[i], peers[j]] = [peers[j]!, peers[i]!]
      }
      await connectionSlots.acquire()
      try {
        lookupSlots.release()
        looking = false
        const info = await getInfo(Buffer.from(hash, 'latin1'), peers.slice(0, PEERS_PER_TORRENT))
        signal.throwIfAborted()
        if (!info) {
          stats.failed++
          return
        }
        stats.fetched++
        if (info.private) return
        await found({ type: 'torrent', hash: info.hash, hashV2: info.hashV2, name: info.name, files: info.files, swarm: swarmOf(result) })
      } finally {
        connectionSlots.release()
      }
    } finally {
      if (looking) lookupSlots.release()
    }
  }

  async function recount (hash: Hash): Promise<void> {
    try {
      const swarm = swarmOf(await getPeers(latin1(Buffer.from(hash, 'hex'))))
      if (!swarm) return
      await found({ type: 'counts', hash, swarm })
      stats.refreshed++
    } finally {
      refreshSlots.release()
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
    const asked = new Recent<number>(ASKED_NODES)
    const tried = new Recent<number>(TRIED_HASHES)
    const queries = joinSet<{ address: number, reply: Value | undefined }>()
    const resolver = new Resolver({ timeout: queryMs, tries: 2 })
    signal.addEventListener('abort', () => resolver.cancel(), { once: true })
    const push = (address: number): void => {
      if (queue.length >= NODE_QUEUE || asked.has(address) || queued.has(address)) return
      queued.add(address)
      queue.push(address)
    }
    for (;;) {
      while (queries.size < SAMPLING && queue.length) {
        const address = queue.shift()!
        queued.delete(address)
        asked.add(address, DULL_NODE)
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
      if (sampled) asked.add(address, Math.min(Math.max(int(get(reply, 'interval')) ?? 60, 10), 21_600))
      for (const node of nodes(reply, loopback)) push(node.address)
      if (!sampled) continue
      const source = { id: latin1(bytes(get(reply, 'id'))!), address }
      const fresh: Hash[] = []
      for (let at = 0; at + 20 <= sampled.length; at += 20) {
        stats.sampled++
        if (!tried.has(sampled.readInt32BE(at))) fresh.push(sampled.toString('hex', at, at + 20))
      }
      if (!fresh.length) continue
      const added = await unknown(fresh)
      signal.throwIfAborted()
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
      spawn(index(hash, source))
    }
  }

  async function refreshCounts (): Promise<void> {
    for (;;) {
      await refreshSlots.acquire()
      await refreshReady.acquire()
      signal.throwIfAborted()
      const [hash] = refreshes
      refreshes.delete(hash!)
      spawn(recount(hash!))
    }
  }

  spawn((async () => {
    dht.socket.bind(port)
    await once(dht.socket, 'listening', { signal })
    spawn(discover())
    spawn(dispatch())
    spawn(refreshCounts())
  })())

  return {
    stats,
    refresh (hashes) {
      for (const hash of hashes) {
        if (signal.aborted || refreshes.size >= REFRESH_QUEUE) return
        if (refreshes.has(hash) || !isHash(hash)) continue
        refreshes.add(hash)
        refreshReady.release()
      }
    },
    done,
    stop,
  }
}
