import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import WebTorrent from 'webtorrent'

const offline = { dht: false, lsd: false, natUpnp: false, natPmp: false, tracker: false, torrentPort: 0 }
const destroy = client => new Promise(resolve => client.destroy(resolve))

/** Downloads a small file from a single seeder and returns the transport that was used. */
async function download (t, { seederUtp, tcpClosed = false }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'magplay-utp-'))
  const seeder = new WebTorrent({ ...offline, utp: seederUtp })
  const leecher = new WebTorrent(offline)
  t.after(async () => {
    await Promise.all([destroy(seeder), destroy(leecher)])
    await fs.rm(dir, { recursive: true, force: true })
  })
  assert.ok(leecher.utp, 'utp-native did not load')
  await fs.writeFile(path.join(dir, 'file.bin'), Buffer.alloc(1024 ** 2, 7))
  const seeded = await new Promise(resolve => seeder.seed(path.join(dir, 'file.bin'), { announce: [] }, resolve))
  const port = seeder.torrentPort
  if (tcpClosed) seeder._connPool.tcpServer.close()
  const torrent = leecher.add(seeded.torrentFile, { path: path.join(dir, 'out') })
  await once(torrent, 'ready')
  let type
  torrent.on('wire', wire => { type = wire.type })
  torrent.addPeer(`127.0.0.1:${port}`)
  await once(torrent, 'done')
  return type
}

test('a TCP-only peer connects without waiting for uTP', { timeout: 4000 }, async t => {
  assert.equal(await download(t, { seederUtp: false }), 'tcpOutgoing')
})

test('a peer that only answers uTP is reached after TCP fails', { timeout: 20_000 }, async t => {
  assert.equal(await download(t, { seederUtp: true, tcpClosed: true }), 'utpOutgoing')
})
