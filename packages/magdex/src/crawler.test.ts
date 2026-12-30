import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import { bytes, get, parse } from './bencode.ts'
import { addressOf, compareDistance, estimate, isPublic, isUsable, nearness, queryEncoder, Recent, startCrawler } from './crawler.ts'
import type { CrawlerOptions } from './crawler.ts'
import { encode } from './bencode.ts'
import { bloomInsert, fakeNode, fakePeer, sampleInfo, sha1 } from './crawler-test-helpers.ts'
import type { Behaviour, NodeOptions } from './crawler-test-helpers.ts'
import type { Found, Hash } from './types.ts'

const TESTING = { loopback: true, queryMs: 300, connectMs: 500, exchangeMs: 1000, graceMs: 100, retryMs: 100 }
const HASH = sha1(sampleInfo())
const OTHER = '03'.repeat(20)
const all = (hashes: Hash[]): Promise<Hash[]> => Promise.resolve(hashes)
const none = (): Promise<Hash[]> => Promise.resolve([])
const ignore = (): Promise<void> => Promise.resolve()

async function until (condition: () => boolean, message: string): Promise<void> {
  for (const end = performance.now() + 5000; !condition(); await sleep(5)) assert.ok(performance.now() < end, message)
}

/** A crawler against a fake node, which lists the sample torrent and knows one peer that has it. */
async function crawl (t: TestContext, options: Partial<CrawlerOptions> = {}, behaviour: Behaviour = 'good', node: NodeOptions = {}, info = sampleInfo()) {
  const peer = await fakePeer(t, behaviour, [info])
  const dht = await fakeNode(t, { samples: [HASH], peerPort: peer.port, ...node })
  const found: Found[] = []
  const crawler = startCrawler({
    bootstrap: [dht.address],
    packetsPerSecond: 1000,
    unknown: all,
    found: item => {
      found.push(item)
      return Promise.resolve()
    },
    ...options,
  }, TESTING)
  t.after(crawler.stop)
  return { crawler, found, peer, dht }
}

test('the BEP 33 test vector', () => {
  const filter = Buffer.alloc(256)
  for (let i = 0; i < 256; i++) bloomInsert(filter, [192, 0, 2, i])
  for (let i = 0; i < 1000; i++) bloomInsert(filter, [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, i >> 8, i & 255])
  assert.equal(estimate(filter), 1225)
  assert.equal(estimate(Buffer.alloc(256)), 0)
  assert.ok(estimate(Buffer.alloc(256, 0xff)) > 6000)
})

test('filters local addresses', () => {
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '127.0.0.1', '169.254.1.1', '224.0.0.1',
    '100.64.0.1', '100.127.255.255', '0.0.0.0', '240.0.0.1', '255.255.255.255']) {
    assert.equal(isPublic(addressOf(ip, 1)), false, ip)
  }
  for (const ip of ['8.8.8.8', '100.128.0.1', '172.32.0.1', '223.255.255.255']) assert.ok(isPublic(addressOf(ip, 1)), ip)
  assert.equal(isUsable(addressOf('8.8.8.8', 0)), false)
  assert.equal(isUsable(addressOf('127.0.0.1', 1)), false)
  assert.ok(isUsable(addressOf('127.0.0.1', 1), true))
  assert.equal(isUsable(addressOf('192.168.1.1', 1), true), false)
})

test('queries are read-only bencode', () => {
  // An id that holds what the encoder looks for
  const id = Buffer.from('6:target20:1:t4:abcd')
  const target = Buffer.alloc(20, 2)
  const t = Buffer.from([0, 0, 0, 7])
  const getPeers = queryEncoder(id, 'get_peers')
  const first = getPeers(7, target)
  assert.deepEqual(first, encode({ a: { id, info_hash: target, scrape: 1 }, q: 'get_peers', ro: 1, t, y: 'q' }))
  for (const name of ['find_node', 'sample_infohashes'] as const) {
    assert.deepEqual(queryEncoder(id, name)(7, target), encode({ a: { id, target }, q: name, ro: 1, t, y: 'q' }))
  }
  // The first packet may still wait in the socket
  getPeers(8, Buffer.alloc(20, 3))
  assert.equal(bytes(get(parse(first), 't'))!.readUInt32BE(), 7)
})

test('orders ids by their whole XOR distance', () => {
  const exact = (id: Buffer, hash: Buffer): bigint => BigInt(`0x${id.toString('hex')}`) ^ BigInt(`0x${hash.toString('hex')}`)
  for (let i = 0; i < 2000; i++) {
    const [hash, a, b] = [randomBytes(20), randomBytes(20), randomBytes(20)]
    // Nodes near a hash share its first bytes, and two may share more with each other
    hash.copy(a, 0, 0, i % 21)
    a.copy(b, 0, 0, i % 19)
    const text = hash.toString('latin1')
    const near = (id: Buffer) => ({ id: id.toString('latin1'), near: nearness(id.toString('latin1'), text) })
    const difference = exact(a, hash) - exact(b, hash)
    assert.equal(Math.sign(compareDistance(near(a), near(b), text)), difference < 0n ? -1 : difference > 0n ? 1 : 0)
  }
})

test('keeps to the packet rate', async t => {
  const { crawler } = await crawl(t, { unknown: none, packetsPerSecond: 100 })
  const started = performance.now()
  crawler.refresh(Array.from({ length: 500 }, (_, i) => i.toString(16).padStart(40, '0')))
  await sleep(600)
  // Ten may be saved up
  const most = 11 + (performance.now() - started + 50) / 10
  assert.ok(crawler.stats.sent <= most && crawler.stats.sent > 30, `${crawler.stats.sent} sent, at most ${most}`)
})

test('gives up on silent nodes', async t => {
  const { dht } = await crawl(t, {}, 'good', { silent: ['sample_infohashes'] })
  // It asks the bootstrap nodes again only once the unanswered query is over
  await until(() => dht.queries.filter(name => name === 'find_node').length > 1, 'still waiting')
})

test('Recent is bounded and expires', () => {
  const recent = new Recent<number>(2)
  recent.add(1, 0)
  assert.equal(recent.has(1), false)
  for (const key of [2, 3, 4, 5]) recent.add(key, 600)
  assert.deepEqual([recent.size, recent.has(3), recent.has(4), recent.has(5)], [2, false, true, true])
})

test('crawls to a torrent', async t => {
  const { crawler, found, dht } = await crawl(t)
  await until(() => found.length > 0, 'nothing found')
  assert.deepEqual(found, [{
    type: 'torrent',
    hash: HASH.toString('hex'),
    hashV2: null,
    name: 'Sample',
    files: [{ path: 'dir/a.mkv', size: 5 }, { path: 'b.srt', size: 7 }],
    swarm: { seeders: 2, leechers: 0 },
  }])
  assert.equal(crawler.stats.fetched, 1)
  assert.ok(dht.readOnly)
})

test('a private torrent is left out, and not asked of more peers', async t => {
  const info = encode({ length: 5, name: 'Members only', private: 1 })
  const { crawler, found, peer } = await crawl(t, {}, 'good', { samples: [sha1(info)] }, info)
  await until(() => crawler.stats.fetched > 0, 'not fetched')
  await sleep(100)
  assert.deepEqual([found, peer.accepted], [[], 1])
})

test('a refresh only counts', async t => {
  const { crawler, found } = await crawl(t, { unknown: none })
  crawler.refresh([OTHER, OTHER, 'not a hash'])
  await until(() => crawler.stats.refreshed > 0, 'not refreshed')
  await sleep(100)
  assert.deepEqual(found, [{ type: 'counts', hash: OTHER, swarm: { seeders: 2, leechers: 0 } }])
  assert.equal(crawler.stats.fetched, 0)
})

test('the refresh queue is bounded and refresh() does not block', async t => {
  const { crawler } = await crawl(t, { unknown: none, packetsPerSecond: 10_000 })
  const hashes = Array.from({ length: 2000 }, (_, i) => i.toString(16).padStart(40, '0'))
  const started = performance.now()
  crawler.refresh(hashes)
  assert.ok(performance.now() - started < 100, 'refresh blocked')
  await until(() => crawler.stats.refreshed >= 1000, 'not refreshed')
  await sleep(100)
  assert.equal(crawler.stats.refreshed, 1000)
})

/** Every search asks for up to a hundred refreshes, so a busy index has them waiting all the time. */
test('endless refreshes do not stop discovery', async t => {
  const { crawler, found } = await crawl(t, { lookups: 4 })
  let next = 0
  const flood = setInterval(() => {
    crawler.refresh(Array.from({ length: 100 }, () => (next++).toString(16).padStart(40, '0')))
  }, 1)
  t.after(() => clearInterval(flood))
  await until(() => found.some(item => item.type === 'torrent'), 'discovery starved')
})

test('a found() that never resolves bounds the work done', async t => {
  const infos = Array.from({ length: 300 }, (_, i) => sampleInfo(`Sample ${i}`))
  const peer = await fakePeer(t, 'good', infos)
  let calls = 0
  const { crawler } = await crawl(t, {
    lookups: 4,
    connections: 2,
    packetsPerSecond: 10_000,
    found: async () => {
      calls++
      await new Promise(() => {})
    },
  }, 'good', { samples: infos.map(sha1), peerPort: peer.port })
  await until(() => calls === 2 && crawler.stats.unknown > 200, 'did not fill up')
  await sleep(300)
  // Two torrents stuck in found(), four lookups waiting for their connection, a full queue and one hash waiting for room.
  assert.deepEqual([calls, crawler.stats.lookups, crawler.stats.unknown], [2, 6, 207])
})

test('a found() that never resolves holds the connection slots', async t => {
  let calls = 0
  const { crawler, peer } = await crawl(t, {
    connections: 1,
    found: async () => {
      calls++
      await new Promise(() => {})
    },
  })
  await until(() => calls === 1, 'nothing found')
  await sleep(200)
  assert.deepEqual([calls, peer.accepted, crawler.stats.fetched], [1, 1, 1])
})

test('a failing unknown() or found() rejects done', async t => {
  const { crawler } = await crawl(t, { unknown: () => Promise.reject(new Error('no index')) })
  await assert.rejects(crawler.done, /no index/)
  await crawler.stop()
  const other = await crawl(t, { found: () => Promise.reject(new Error('disk full')) })
  await assert.rejects(other.crawler.done, /disk full/)
})

test('a port in use rejects done', async t => {
  const socket = createSocket('udp4')
  socket.bind(0, '0.0.0.0')
  await once(socket, 'listening')
  t.after(() => socket.close())
  const crawler = startCrawler({ port: socket.address().port, bootstrap: [], unknown: all, found: ignore })
  await assert.rejects(crawler.done, /EADDRINUSE/)
  await crawler.stop()
})

test('stop releases the port', async () => {
  const probe = createSocket('udp4')
  probe.bind(0, '0.0.0.0')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise<void>(resolve => probe.close(resolve))
  const crawler = startCrawler({ port, bootstrap: [], unknown: all, found: ignore })
  await sleep(50)
  await crawler.stop()
  await crawler.done
  const again = createSocket('udp4')
  again.bind(port, '0.0.0.0')
  await once(again, 'listening')
  again.close()
})

test('stops at once', async () => {
  const crawler = startCrawler({ bootstrap: [], unknown: all, found: ignore }, TESTING)
  await crawler.stop()
  await crawler.done
  await sleep(50)
  assert.equal(crawler.stats.sent, 0)
})

const resources = (): string[] => process.getActiveResourcesInfo().filter(name => /Timeout|TCPSOCKET|TCPSocket|UDP/i.test(name)).sort()

/** Stops once the stage is reached, then checks that nothing is left running and no callback follows. */
async function stopsDuring (t: TestContext, stage: {
  behaviour?: Behaviour
  node?: NodeOptions
  hang?: 'unknown' | 'found'
  reached: (crawled: Awaited<ReturnType<typeof crawl>>, hung: boolean) => boolean
}): Promise<void> {
  let hung = false
  let calls = 0
  let release = (): void => {}
  const released = new Promise<void>(resolve => { release = resolve })
  const reach = async (name: 'unknown' | 'found'): Promise<void> => {
    calls++
    if (stage.hang !== name) return
    hung = true
    await released
  }
  const peer = await fakePeer(t, stage.behaviour ?? 'good')
  const dht = await fakeNode(t, { samples: [HASH], peerPort: peer.port, ...stage.node })
  await sleep(20) // until the sockets of earlier tests are closed
  const before = resources()
  const crawler = startCrawler({
    bootstrap: [dht.address],
    unknown: async hashes => {
      await reach('unknown')
      return hashes
    },
    found: async () => await reach('found'),
  }, TESTING)
  await until(() => stage.reached({ crawler, found: [], peer, dht }, hung), 'stage not reached')
  const started = performance.now()
  await crawler.stop()
  assert.ok(performance.now() - started < 200, 'slow stop')
  const after = calls
  release()
  await until(() => peer.open.size === 0, 'connection left open')
  await tick()
  await sleep(20)
  assert.equal(calls, after)
  // The test's own sleep timers are over by now.
  assert.deepEqual(resources(), before)
}

test('stops during bootstrap', async t => {
  await stopsDuring(t, { node: { silent: ['find_node'] }, reached: ({ dht }) => dht.queries.length > 0 })
})

test('stops during sampling', async t => {
  await stopsDuring(t, { node: { silent: ['sample_infohashes'] }, reached: ({ dht }) => dht.queries.includes('sample_infohashes') })
})

test('stops while unknown() is pending', async t => {
  await stopsDuring(t, { hang: 'unknown', reached: (_, hung) => hung })
})

test('stops during a lookup', async t => {
  await stopsDuring(t, { node: { silent: ['get_peers'] }, reached: ({ dht }) => dht.queries.includes('get_peers') })
})

test('stops during a metadata fetch', async t => {
  await stopsDuring(t, { behaviour: 'stall', reached: ({ peer }) => peer.open.size > 0 })
})

test('stops while found() is pending', async t => {
  await stopsDuring(t, { hang: 'found', reached: (_, hung) => hung })
})
