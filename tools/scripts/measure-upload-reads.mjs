// What uploading costs in disk reads, with a given number of pieces cached in memory. One seeder and PEERS downloaders
// over loopback in this process; the downloaders keep nothing. Each downloader takes KBPS, like a peer in a real swarm
// whose requests trickle in; unlimited ones ask for a whole piece at once, which any cache serves well.
// SLOTS, PEERS, KBPS, SECONDS, SIZE_MB and DIR come from the environment.
// For reads that reach the disk, run it where memory is limited, so the page cache can't hold the file:
//   docker run --rm -i --network none --memory 768m --entrypoint node -e SLOTS=0 IMAGE --input-type=module - < this-file
import { randomFillSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import FSChunkStore from 'fs-chunk-store'
import WebTorrent from 'webtorrent'

const SLOTS = Number(process.env.SLOTS ?? 0)
const PEERS = Number(process.env.PEERS ?? 8)
const SIZE = Number(process.env.SIZE_MB ?? 1024) * 1024 ** 2
const KBPS = Number(process.env.KBPS ?? 512)
const SECONDS = Number(process.env.SECONDS ?? 60)
const dir = fs.mkdtempSync(path.join(process.env.DIR ?? '/tmp', 'upload-reads-'))
const file = path.join(dir, 'data.bin')

const fd = fs.openSync(file, 'w')
const block = Buffer.alloc(8 * 1024 ** 2)
for (let at = 0; at < SIZE; at += block.length) fs.writeSync(fd, randomFillSync(block), 0, Math.min(block.length, SIZE - at))
fs.fsyncSync(fd)
fs.closeSync(fd)

let asked = 0
class CountingStore extends FSChunkStore {
  get (index, opts, cb) {
    asked += opts?.length ?? this.chunkLength
    return super.get(index, opts, cb)
  }
}
/** A downloader's store: pieces are verified before they get here, then dropped. */
class NullStore {
  constructor (chunkLength) { this.chunkLength = chunkLength }
  put (index, buf, cb) { queueMicrotask(() => cb(null)) }
  get (index, opts, cb) { queueMicrotask(() => (cb ?? opts)(new Error('not kept'))) }
  close (cb) { cb?.() }
  destroy (cb) { cb?.() }
}

/** Bytes this process has had read from block devices; null outside Linux. */
const fromDisk = () => {
  try { return Number(/^read_bytes: (\d+)/m.exec(fs.readFileSync('/proc/self/io', 'utf8'))[1]) } catch { return null }
}

const quiet = { dht: false, lsd: false, natUpnp: false, natPmp: false, utp: false, torrentPort: 0 }
const seeder = new WebTorrent(quiet)
const seeded = await new Promise(resolve => seeder.seed(file, { store: CountingStore, storeCacheSlots: SLOTS, pieceLength: 4 * 1024 ** 2, announce: [], private: true }, resolve))
const meta = seeded.torrentFile
const data = seeded.path
await new Promise(resolve => seeder.remove(seeded.infoHash, resolve))
// Added again over the file itself, so uploads read what a download would have left behind
const served = await new Promise(resolve => seeder.add(meta, { path: path.dirname(file), store: CountingStore, storeCacheSlots: SLOTS }, resolve))
if (!served.done) throw new Error(`the seeder did not find its data (${data})`)

asked = 0
const diskBefore = fromDisk()
const started = performance.now()
const peers = Array.from({ length: PEERS }, () => new WebTorrent({ ...quiet, downloadLimit: KBPS * 1024 }))
const all = Promise.all(peers.map(peer => new Promise(resolve => {
  const torrent = peer.add(meta, { store: NullStore, storeCacheSlots: 0, strategy: 'rarest' })
  torrent.on('done', resolve)
  torrent.on('infoHash', () => torrent.addPeer(`127.0.0.1:${seeder.torrentPort}`))
})))
await Promise.race([all, new Promise(resolve => setTimeout(resolve, SECONDS * 1000))])
const seconds = (performance.now() - started) / 1000
const sent = served.uploaded
const disk = diskBefore === null ? null : fromDisk() - diskBefore
const mb = bytes => Math.round(bytes / 1024 ** 2)
console.log(JSON.stringify({ slots: SLOTS, peers: PEERS, kbps: KBPS, sentMB: mb(sent), askedOfFilesMB: mb(asked), readFromDiskMB: disk === null ? null : mb(disk), asked: +(asked / sent).toFixed(2), seconds: +seconds.toFixed(1) }))

await Promise.all([seeder, ...peers].map(client => new Promise(resolve => client.destroy(resolve))))
fs.rmSync(dir, { recursive: true, force: true })
process.exit(0)
