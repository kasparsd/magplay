// Fetches a torrent's info dictionary from a peer (BEP 10 extension protocol, BEP 9 ut_metadata).
import { createHash, randomBytes } from 'node:crypto'
import { Socket } from 'node:net'
import { bytes, encode, entries, get, int, list, parse, split } from './bencode.ts'
import type { Value } from './bencode.ts'
import type { Hash, TorrentFile } from './types.ts'

/** Every connection may be receiving this much, so it bounds the crawler's memory. A 100 GB torrent of 1 MB pieces needs 2 MB. */
const MAX_METADATA = 2 << 20
/** Torrents with more are skipped: reading a list of 90,000 files, which fits in MAX_METADATA, blocks for most of a second on a
 * small machine. */
const MAX_FILES = 20_000
/** Room for a metadata piece and for the bitfield of a very large torrent, which peers send unasked. */
const MAX_MESSAGE = 512 << 10
export const PIECE = 16 << 10
const PIPELINE = 8
export const PROTOCOL = Buffer.from('\x13BitTorrent protocol')
export const EXTENDED = 20
/** The id peers use when they send us ut_metadata messages. */
export const OUR_UT_METADATA = 1

export interface Info {
  /** The v1 hash when there is one, else the start of `hashV2`. A hybrid is also announced by its v2 hash. */
  hash: Hash
  hashV2: string | null
  /** BEP 27: only meant for its tracker's members. */
  private: boolean
  name: string
  files: TorrentFile[]
}

export interface Timeouts {
  connectMs?: number
  exchangeMs?: number
}

export interface Peer {
  host: string
  port: number
}

/** One extension protocol message with its length prefix. */
export function extensionMessage (id: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(6)
  header.writeUInt32BE(payload.length + 2)
  header[4] = EXTENDED
  header[5] = id
  return Buffer.concat([header, payload])
}

/**
 * Resolves with undefined for any failure, including an abort: there are always other peers.
 * Nearly all peers that have the metadata connect within 1.5 s; 2 s also leaves room for one lost packet, which is sent
 * again after a second.
 */
export async function fetchInfo (peer: Peer, hash: Buffer, signal: AbortSignal, { connectMs = 2000, exchangeMs = 15_000 }: Timeouts = {}): Promise<Info | undefined> {
  if (signal.aborted) return
  const socket = new Socket()
  const destroy = (): void => { socket.destroy() }
  let wake = (): void => {}
  socket.on('error', () => {}) // 'close' follows
  socket.on('readable', () => wake())
  socket.on('close', () => wake())
  let timer = setTimeout(destroy, connectMs)
  socket.once('connect', () => {
    clearTimeout(timer)
    timer = setTimeout(destroy, exchangeMs)
  })
  signal.addEventListener('abort', destroy, { once: true })

  // Reading only on demand is the backpressure: the socket stops once it holds what was asked for.
  const read = async (length: number): Promise<Buffer> => {
    for (;;) {
      const chunk = socket.read(length) as Buffer | null
      if (chunk?.length === length) return chunk
      if (chunk || socket.destroyed || socket.readableEnded) throw new Error('the peer closed the connection')
      await new Promise<void>(resolve => { wake = resolve })
    }
  }
  try {
    socket.connect(peer.port, peer.host)
    const data = await exchange(socket, read, hash)
    return data && parseInfo(data)
  } catch {
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', destroy)
    socket.destroy()
  }
}

async function exchange (socket: Socket, read: (length: number) => Promise<Buffer>, hash: Buffer): Promise<Buffer | undefined> {
  const reserved = Buffer.alloc(8)
  reserved[5] = 0x10 // BEP 10: we speak the extension protocol.
  socket.write(Buffer.concat([PROTOCOL, reserved, hash, Buffer.from('-MI0000-'), randomBytes(12)]))
  const handshake = await read(68)
  if (!handshake.subarray(0, 20).equals(PROTOCOL) || !(handshake[25]! & 0x10) || !handshake.subarray(28, 48).equals(hash)) return
  socket.write(extensionMessage(0, encode({ m: { ut_metadata: OUR_UT_METADATA } })))

  /** The next extension message; other messages are skipped. */
  const receive = async (): Promise<{ id: number, payload: Buffer }> => {
    for (;;) {
      const length = (await read(4)).readUInt32BE()
      if (length > MAX_MESSAGE) throw new Error('message too large')
      if (length === 0) continue
      const message = await read(length)
      if (length >= 2 && message[0] === EXTENDED) return { id: message[1]!, payload: message.subarray(2) }
    }
  }

  let peerId: number | undefined
  let size: number | undefined
  while (peerId === undefined || size === undefined) {
    const { id, payload } = await receive()
    if (id !== 0) continue
    const dict = split(payload)?.[0]
    peerId = int(get(get(dict, 'm'), 'ut_metadata'))
    size = int(get(dict, 'metadata_size'))
    if (peerId === undefined || peerId < 1 || peerId > 255 || size === undefined || size < 1 || size > MAX_METADATA) return
  }

  // Pieces are kept as they arrive, so a claimed size alone costs next to no memory.
  const count = Math.ceil(size / PIECE)
  const pieces = new Array<Buffer | undefined>(count)
  let requested = 0
  const request = (): void => {
    if (requested < count) socket.write(extensionMessage(peerId, encode({ msg_type: 0, piece: requested++ })))
  }
  while (requested < Math.min(count, PIPELINE)) request()
  for (let missing = count; missing > 0;) {
    const { id, payload } = await receive()
    if (id !== OUR_UT_METADATA) continue
    const parts = split(payload)
    if (!parts) return
    const [dict, data] = parts
    const type = int(get(dict, 'msg_type'))
    if (type === undefined || type === 2) return
    if (type !== 1) continue
    const index = int(get(dict, 'piece'))
    if (index === undefined || index < 0 || index >= count || pieces[index] || data.length !== Math.min(PIECE, size - index * PIECE)) return
    // A copy: the view would keep the whole received chunk alive.
    pieces[index] = Buffer.from(data)
    missing--
    request()
  }
  const data = Buffer.concat(pieces as Buffer[])
  // The DHT knows v2 torrents by the first 20 bytes of their SHA-256.
  if (digest('sha1', data).equals(hash) || digest('sha256', data).subarray(0, 20).equals(hash)) return data
}

const digest = (algorithm: 'sha1' | 'sha256', data: Buffer): Buffer => createHash(algorithm).update(data).digest()

/** `key.utf-8` when present, else `key`. */
const preferred = (dict: Value, key: string): Value | undefined => get(dict, `${key}.utf-8`) ?? get(dict, key)

/** Lossy UTF-8. */
const text = (value: Value | undefined): string | undefined => bytes(value)?.toString('utf8')

function length (dict: Value): number | undefined {
  const size = int(get(dict, 'length'))
  if (size !== undefined && size >= 0) return size
}

/** The files of a BEP 52 tree: directories are dictionaries, and a file is one whose only key is empty. */
function * treeFiles (tree: Value, parents: string[] = []): Generator<{ parts: string[], file: Value }> {
  for (const [key, value] of entries(tree)) {
    if (key.length) yield * treeFiles(value, [...parents, key.toString('utf8')])
    else yield { parts: parents, file: value }
  }
}

/** The files of a v1 list; undefined parts for a malformed path. */
function * listFiles (values: Iterable<Value>): Generator<{ parts: string[] | undefined, file: Value }> {
  for (const file of values) {
    const path = preferred(file, 'path')
    const parts = [...(path && list(path)) ?? []].map(text)
    yield { parts: path && list(path) && parts.every(part => part !== undefined) ? parts : undefined, file }
  }
}

export function parseInfo (data: Buffer): Info | undefined {
  const info = parse(data)
  if (!info) return
  const name = text(preferred(info, 'name'))
  if (!name) return
  const isPrivate = int(get(info, 'private')) === 1
  const values = get(info, 'files')
  const tree = get(info, 'file tree')
  // A hybrid has both forms of the list.
  const v1 = values !== undefined || get(info, 'length') !== undefined
  if (!v1 && !tree) return
  const sha256 = v1 ? null : digest('sha256', data).toString('hex')
  const about = { hash: sha256?.slice(0, 40) ?? digest('sha1', data).toString('hex'), hashV2: sha256, private: isPrivate, name }
  if (v1 && !values) {
    const size = length(info)
    return size === undefined ? undefined : { ...about, files: [{ path: name, size }] }
  }
  const listed = values && list(values)
  if (values && !listed) return
  const files: TorrentFile[] = []
  let total = 0
  for (const { parts, file } of listed ? listFiles(listed) : treeFiles(tree!)) {
    // BEP 47 padding files are not real files.
    if (bytes(get(file, 'attr'))?.includes('p')) continue
    const size = length(file)
    if (!parts || size === undefined) return
    total += size
    if (total > Number.MAX_SAFE_INTEGER || files.length === MAX_FILES) return
    files.push({ path: parts.join('/'), size })
  }
  if (files.length) return { ...about, files }
}
