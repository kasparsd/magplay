import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import { bytes, get, parse } from './bencode.ts'
import { addressOf, compareDistance, estimate, isPublic, isUsable, Hosts, limitsOf, nearness, queryEncoder, Recent, startCrawler } from './crawler.ts'
import type { CrawlerOptions, Testing } from './crawler.ts'
import { encode } from './bencode.ts'
import { bloomInsert, fakeNode, fakePeer, sampleInfo, sha1 } from './crawler-test-helpers.ts'
import type { Behaviour, NodeOptions } from './crawler-test-helpers.ts'
import type { Found, Hash } from './types.ts'

const TESTING = { loopback: true, queryMs: 300, connectMs: 500, exchangeMs: 1000, retryMs: 100, hostRest: 0, perHost: 1000 }
const HASH = sha1(sampleInfo())
const OTHER = '03'.repeat(20)
const all = (hashes: Hash[]): Promise<Hash[]> => Promise.resolve(hashes)
const none = (): Promise<Hash[]> => Promise.resolve([])
const ignore = (): Promise<void> => Promise.resolve()

async function until (condition: () => boolean, message: string): Promise<void> {
  for (const end = performance.now() + 5000; !condition(); await sleep(5)) assert.ok(performance.now() < end, message)
}

/** A crawler against a fake node, which lists the sample torrent and knows one peer that has it. */
async function crawl (t: TestContext, options: Partial<CrawlerOptions> = {}, behaviour: Behaviour = 'good', node: NodeOptions = {}, info = sampleInfo(), testing: Testing = TESTING) {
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
  }, testing)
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
  assert.deepEqual(first, encode({ a: { id, info_hash: target }, q: 'get_peers', ro: 1, t, y: 'q' }))
  assert.deepEqual(queryEncoder(id, 'scrape')(7, target), encode({ a: { id, info_hash: target, scrape: 1 }, q: 'get_peers', ro: 1, t, y: 'q' }))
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
  const recent = new Recent(2)
  recent.add(1, 0)
  assert.equal(recent.has(1), false)
  for (const key of [2, 3, 4, 5]) recent.add(key, 600)
  assert.deepEqual([recent.size, recent.has(3), recent.has(4), recent.has(5)], [2, false, true, true])
})

test('Recent holds exactly the newest keys, however they collide', () => {
  const cap = 500
  const recent = new Recent(cap)
  const added: number[] = []
  // Neighbours and repeats, positive and negative
  for (let i = 0; i < 20_000; i++) {
    const key = i % 3 ? randomBytes(4).readInt32LE() : i - 10_000
    recent.add(key, 600)
    if (!added.slice(-cap).includes(key)) added.push(key)
  }
  assert.equal(recent.size, cap)
  assert.ok(added.slice(-cap).every(key => recent.has(key)))
  assert.ok(!added.slice(0, -cap).some(key => recent.has(key) && !added.slice(-cap).includes(key)))
})

test('limits follow the connections, and never fall below those for 60', () => {
  const today = { packetsPerSecond: 150, lookups: 40, sampling: 16, hashQueue: 200, connectQueue: 200, askedNodes: 30_000, triedHashes: 100_000 }
  assert.deepEqual(limitsOf(60), today)
  assert.deepEqual(limitsOf(600), { packetsPerSecond: 1500, lookups: 400, sampling: 160, hashQueue: 2000, connectQueue: 2000, askedNodes: 300_000, triedHashes: 1_000_000 })
  assert.deepEqual(limitsOf(6), { ...today, packetsPerSecond: 15 })
  const { lookups, sampling } = limitsOf(2000)
  assert.ok(lookups + 3 * Math.ceil(lookups / 2) + sampling < 4096, 'more queries in flight than fit, and they are dropped')
})

test('an address is free again only after its connection and a rest', () => {
  const [first, samePlace, other] = [addressOf('8.8.8.8', 1), addressOf('8.8.8.8', 2), addressOf('8.8.4.4', 1)]
  const hosts = new Hosts(600)
  hosts.take(first)
  assert.deepEqual([hosts.isFree(samePlace), hosts.isFree(other)], [false, true])
  hosts.release(first)
  assert.equal(hosts.isFree(samePlace), false)
  assert.ok(hosts.freeFrom(samePlace) > performance.now() + 590_000)
  assert.equal(hosts.freeFrom(other), 0)
  const restless = new Hosts(0)
  restless.take(first)
  restless.release(first)
  assert.ok(restless.isFree(samePlace))
})

test('addresses are forgotten once they have rested', async () => {
  const hosts = new Hosts(0.05)
  const use = (ip: number): void => {
    hosts.take(ip * 65536)
    hosts.release(ip * 65536)
  }
  for (let ip = 0; ip < 1000; ip++) use(ip)
  await sleep(60)
  use(1000)
  assert.equal(hosts.size, 1)
})

test('peers at one address are asked one at a time, and none is lost', async t => {
  const infos = Array.from({ length: 3 }, (_, i) => sampleInfo(`Sample ${i}`))
  const peer = await fakePeer(t, 'good', infos)
  const { found } = await crawl(t, {}, 'good', { samples: infos.map(sha1), peerPort: peer.port })
  await until(() => found.length === 3, 'a torrent was dropped')
  assert.deepEqual([peer.accepted, peer.most], [3, 1])
})

test('many connections are still one at a time to each address', async t => {
  const infos = Array.from({ length: 40 }, (_, i) => sampleInfo(`Sample ${i}`))
  const first = await fakePeer(t, 'good', infos)
  // Another port at the same address
  const second = await fakePeer(t, 'good', infos)
  let most = 0
  const watch = setInterval(() => { most = Math.max(most, first.open.size + second.open.size) }, 0)
  t.after(() => clearInterval(watch))
  const { found } = await crawl(t, { connections: 2000 }, 'good', { samples: infos.map(sha1), peerPort: first.port, otherPorts: [second.port] }, infos[0], { ...TESTING, hostRest: 0.02 })
  await until(() => found.length === 40, 'a torrent was dropped')
  assert.deepEqual([first.most, second.most, most], [1, 1, 1])
  assert.equal(first.accepted + second.accepted, 40)
})

test('waits for an address that rests', async t => {
  const infos = [sampleInfo('One'), sampleInfo('Two')]
  const peer = await fakePeer(t, 'good', infos)
  const { crawler, found } = await crawl(t, {}, 'good', { samples: infos.map(sha1), peerPort: peer.port }, infos[0], { ...TESTING, hostRest: 2 })
  await until(() => found.length === 1, 'nothing found')
  await sleep(500)
  assert.equal(peer.accepted, 1)
  await until(() => found.length === 2, 'the second was dropped')
  assert.equal(crawler.stats.failed, 0)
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
  assert.equal(dht.queries.filter(name => name === 'get_peers').length, 1)
})

test('a torrent nobody counts is still found', async t => {
  const { found } = await crawl(t, {}, 'good', { silent: ['scrape'] })
  await until(() => found.length > 0, 'nothing found')
  assert.equal(found[0]!.swarm, null)
})

test('a node that lists made-up torrents at one address does not hold up others', async t => {
  const liar = await fakeNode(t, { samples: Array.from({ length: 440 }, () => randomBytes(20)), peerPort: 1, dead: true })
  const honest = await fakeNode(t, { samples: [HASH], peerPort: (await fakePeer(t, 'good')).port })
  const found: Found[] = []
  const crawler = startCrawler({
    bootstrap: [liar.address, honest.address],
    packetsPerSecond: 1000,
    unknown: all,
    found: item => {
      found.push(item)
      return Promise.resolve()
    },
  }, { ...TESTING, hostRest: 5, perHost: 10 })
  t.after(crawler.stop)
  await until(() => found.length === 1 && crawler.stats.withPeers === 101, 'held up')
  assert.equal(crawler.stats.unknown, 101, 'no more than 100 of one reply')
  assert.ok(crawler.stats.failed >= 89 && crawler.stats.failed <= 91, 'only ten wait for the address')
})

test('a torrent goes back in line until its other peers may be asked', async t => {
  // Nobody listens at these, and one address may be used every 100 ms
  const { found, peer } = await crawl(t, {}, 'good', { otherPorts: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, sampleInfo(), { ...TESTING, hostRest: 0.1 })
  await until(() => found.length > 0, 'given up')
  assert.equal(peer.accepted, 1)
})

test('a full filter is no count', async t => {
  const { found } = await crawl(t, {}, 'good', { fullFilters: true })
  await until(() => found.length > 0, 'nothing found')
  // The empty filter of the peers still counts
  assert.deepEqual(found[0]!.swarm, { seeders: 0, leechers: 0 })
})

test('a torrent that was not fetched is not counted', async t => {
  const { crawler, dht } = await crawl(t, {}, 'wrong-data')
  await until(() => crawler.stats.failed > 0, 'not tried')
  await sleep(50)
  assert.ok(!dht.queries.includes('scrape'))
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

test('an indexed torrent that is listed again is counted again, once', async t => {
  const asked: Hash[][] = []
  const nodes = [await fakeNode(t, { samples: [HASH] }), await fakeNode(t, { samples: [HASH] })]
  let listed = 0
  const { crawler, found } = await crawl(t, {
    bootstrap: nodes.map(node => node.address),
    // The second node lists it when the first recount is long over
    unknown: async () => {
      if (++listed > 1) await sleep(200)
      return []
    },
    stalest: hashes => {
      asked.push(hashes)
      return Promise.resolve({ hash: hashes[0]!, seeders: 0 })
    },
  }, 'good', {}, sampleInfo(), { ...TESTING, recountMs: 20 })
  await until(() => crawler.stats.seenAgain === 2, 'not listed twice')
  await sleep(200)
  assert.deepEqual(found, [{ type: 'counts', hash: HASH.toString('hex'), swarm: { seeders: 2, leechers: 0 } }])
  assert.deepEqual(asked, [[HASH.toString('hex')]])
  const { seenAgain, recounted, revived, refreshed, unknown } = crawler.stats
  assert.deepEqual([seenAgain, recounted, revived, refreshed, unknown], [2, 1, 1, 0, 0])
})

test('one node offers few of the torrents to count again, and none is counted when the index says so', async t => {
  let asked: Hash[] = []
  const { crawler, dht } = await crawl(t, {
    unknown: none,
    stalest: hashes => {
      asked = hashes
      return Promise.resolve(null)
    },
  }, 'good', { samples: Array.from({ length: 50 }, () => randomBytes(20)) }, sampleInfo(), { ...TESTING, recountMs: 20 })
  await until(() => asked.length > 0, 'not asked')
  await sleep(100)
  assert.deepEqual([asked.length, crawler.stats.seenAgain, crawler.stats.recounted], [5, 50, 0])
  assert.ok(!dht.queries.includes('scrape'))
})

test('peers from nodes that cannot count say that somebody is there', async t => {
  const { crawler, found } = await crawl(t, { unknown: none }, 'good', { noCounts: true, otherPorts: [1, 2] })
  crawler.refresh([OTHER])
  await until(() => found.length > 0, 'not refreshed')
  assert.deepEqual(found, [{ type: 'counts', hash: OTHER, swarm: { seeders: null, leechers: 1 } }], 'one address, whatever its ports')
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

test('new torrents are counted while refreshes wait', async t => {
  // One count at a time
  const { crawler, found } = await crawl(t, {
    lookups: 1,
    unknown: hashes => {
      crawler.refresh(Array.from({ length: 900 }, (_, i) => i.toString(16).padStart(40, '0')))
      return all(hashes)
    },
  })
  await until(() => found.some(item => item.type === 'torrent'), 'the torrent was held up')
  assert.ok(crawler.stats.refreshed < 450, `after ${crawler.stats.refreshed} refreshes`)
})

test('opens no connection after a stop', async t => {
  const infos = Array.from({ length: 20 }, (_, i) => sampleInfo(`Sample ${i}`))
  const peer = await fakePeer(t, 'stall')
  const { crawler } = await crawl(t, { connections: 1 }, 'good', { samples: infos.map(sha1), peerPort: peer.port })
  await until(() => peer.open.size === 1 && crawler.stats.withPeers === 20, 'nothing waits')
  const { accepted } = peer
  await crawler.stop()
  await sleep(200)
  assert.deepEqual([peer.accepted, peer.open.size], [accepted, 0])
})

test('a found() that never resolves bounds the work done', async t => {
  const infos = Array.from({ length: 440 }, (_, i) => sampleInfo(`Sample ${i}`))
  const peer = await fakePeer(t, 'good', infos)
  const nodes = await Promise.all(Array.from({ length: 5 }, async (_, i) => await fakeNode(t, { samples: infos.slice(i * 88, (i + 1) * 88).map(sha1), peerPort: peer.port })))
  let calls = 0
  const { crawler } = await crawl(t, {
    bootstrap: nodes.map(node => node.address),
    lookups: 4,
    connections: 2,
    packetsPerSecond: 10_000,
    found: async () => {
      calls++
      await new Promise(() => {})
    },
  })
  // The one address they all share is used by one at a time
  await until(() => calls === 2 && crawler.stats.fetched === 4 && crawler.stats.unknown > 200, 'did not fill up')
  await sleep(300)
  // Two torrents stuck in found(), two waiting to be counted, 196 for a connection and four for room to do so, a full queue
  // of hashes and one waiting for room in that.
  assert.deepEqual([calls, crawler.stats.fetched, crawler.stats.lookups, crawler.stats.unknown], [2, 4, 204, 405])
})

test('a found() that never resolves is not called again for the same torrent', async t => {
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

test('stops during a count', async t => {
  await stopsDuring(t, { node: { silent: ['scrape'] }, reached: ({ dht }) => dht.queries.includes('scrape') })
})

test('stops during a metadata fetch', async t => {
  await stopsDuring(t, { behaviour: 'stall', reached: ({ peer }) => peer.open.size > 0 })
})

test('stops while found() is pending', async t => {
  await stopsDuring(t, { hang: 'found', reached: (_, hung) => hung })
})
