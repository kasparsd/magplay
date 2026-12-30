// A fake DHT node and BitTorrent peer on loopback.
import { createHash } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { createServer } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import type { TestContext } from 'node:test'
import { bytes, encode, get, int, parse } from './bencode.ts'
import type { Encodable } from './bencode.ts'
import { extensionMessage, EXTENDED, OUR_UT_METADATA, PIECE } from './metadata.ts'

export const sha1 = (data: Buffer): Buffer => createHash('sha1').update(data).digest()

/** Big enough for two pieces. */
export function sampleInfo (name = 'Sample'): Buffer {
  return encode({
    files: [
      { length: 5, path: ['dir', 'a.mkv'] },
      { attr: 'p', length: 9, path: ['.pad'] },
      { length: 7, path: ['b.srt'] },
    ],
    name,
    pieces: Buffer.alloc(20_000, 7),
  })
}

export type Behaviour = 'good' | 'wrong-data' | 'oversized' | 'stall' | 'trickle'

export async function fakePeer (t: TestContext, behaviour: Behaviour, infos: Buffer[] = [sampleInfo()]) {
  const open = new Set<Socket>()
  const peer = { port: 0, open, accepted: 0, most: 0 }
  const server = createServer(socket => {
    peer.accepted++
    open.add(socket)
    peer.most = Math.max(peer.most, open.size)
    socket.on('error', () => {})
    socket.on('close', () => open.delete(socket))
    answer(socket, behaviour, infos)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  peer.port = (server.address() as AddressInfo).port
  t.after(() => {
    server.close()
    for (const socket of open) socket.destroy()
  })
  return peer
}

function answer (socket: Socket, behaviour: Behaviour, infos: Buffer[]): void {
  let info: Buffer
  let received = Buffer.alloc(0)
  let greeted = false
  const write = (data: Buffer): void => {
    if (behaviour !== 'trickle') {
      socket.write(data)
      return
    }
    // In small chunks, so that the reader has to accumulate them.
    for (let at = 0; at < data.length; at += 100) socket.write(data.subarray(at, at + 100))
  }
  socket.on('data', chunk => {
    received = Buffer.concat([received, chunk])
    if (behaviour === 'stall') return
    if (!greeted) {
      if (received.length < 68) return
      greeted = true
      const asked = received.subarray(28, 48)
      info = Buffer.from(infos.find(candidate => sha1(candidate).equals(asked)) ?? infos[0]!)
      if (behaviour === 'wrong-data') info[info.length - 2]! ^= 1
      write(received.subarray(0, 68))
      received = received.subarray(68)
      // An unrelated message first: a bitfield, and a keep-alive.
      write(Buffer.from([0, 0, 0, 2, 5, 0xff, 0, 0, 0, 0]))
      const size = behaviour === 'oversized' ? (8 << 20) + 1 : info.length
      write(extensionMessage(0, encode({ m: { ut_metadata: 3 }, metadata_size: size })))
    }
    while (received.length >= 4 && received.length >= 4 + received.readUInt32BE()) {
      const message = received.subarray(4, 4 + received.readUInt32BE())
      received = received.subarray(4 + message.length)
      if (message[0] !== EXTENDED || message[1] !== 3) continue
      const piece = int(get(parse(message.subarray(2)), 'piece'))!
      const header = encode({ msg_type: 1, piece, total_size: info.length })
      write(extensionMessage(OUR_UT_METADATA, Buffer.concat([header, info.subarray(piece * PIECE, (piece + 1) * PIECE)])))
    }
  })
}

export function bloomInsert (filter: Buffer, ip: number[]): void {
  const hash = sha1(Buffer.from(ip))
  for (const at of [0, 2]) {
    const bit = hash.readUInt16LE(at) % (filter.length * 8)
    filter[bit >> 3]! |= 1 << (bit % 8)
  }
}

const compact = (port: number, last = 1): Buffer => Buffer.from([127, 0, 0, last, port >> 8, port & 255])

export interface NodeOptions {
  /** Hashes it lists. */
  samples?: Buffer[]
  peerPort?: number
  /** More peers, at the same address. */
  otherPorts?: number[]
  /** Its peers are at an address where nobody is. */
  dead?: boolean
  /** Query names it never answers; `scrape` is a get_peers that asks for counts. */
  silent?: string[]
  /** It counts with filters that have every bit set. */
  fullFilters?: boolean
  /** It doesn't know about counts, and always answers with peers. */
  noCounts?: boolean
}

/** A DHT node that knows some hashes, one peer and itself. Like libtorrent, it gives counts or peers, never both. */
export async function fakeNode (t: TestContext, { samples = [], peerPort, otherPorts = [], silent = [], fullFilters = false, noCounts = false, dead = false }: NodeOptions = {}) {
  const socket = createSocket('udp4')
  const node = { address: '', queries: [] as string[], readOnly: true }
  const id = Buffer.alloc(20, 9)
  socket.bind(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  node.address = `127.0.0.1:${port}`
  socket.on('message', (data, from) => {
    const query = parse(data)
    const scrape = int(get(get(query, 'a'), 'scrape')) === 1
    const name = scrape ? 'scrape' : bytes(get(query, 'q'))!.toString()
    node.queries.push(name)
    node.readOnly &&= int(get(query, 'ro')) === 1
    if (silent.includes(name)) return
    let r: Record<string, Encodable> = { id, nodes: Buffer.concat([id, compact(port)]) }
    if (name === 'sample_infohashes') r.samples = Buffer.concat(samples)
    if (name === 'get_peers' || (scrape && noCounts)) r = { id, values: [...peerPort ? [peerPort] : [], ...otherPorts].map(peer => compact(peer, dead ? 2 : 1)) }
    if (scrape && !noCounts) {
      const seeds = Buffer.alloc(256, fullFilters ? 0xff : 0)
      bloomInsert(seeds, [1, 2, 3, 4])
      bloomInsert(seeds, [5, 6, 7, 8])
      r = { BFpe: Buffer.alloc(256), BFsd: seeds, id, nodes: r.nodes! }
    }
    socket.send(encode({ r, t: bytes(get(query, 't'))!, y: 'r' }), from.port, from.address)
  })
  t.after(() => new Promise<void>(resolve => socket.close(resolve)))
  return node
}
