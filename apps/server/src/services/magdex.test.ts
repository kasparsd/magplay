import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { SourceError } from '@magplay/indexers'
import type { Magdex } from 'magdex'
import { createMagdexService } from './magdex.ts'
import type { LoadMagdex, MagdexOptions } from './magdex.ts'

type Torrent = Awaited<ReturnType<Magdex['search']>>['items'][number]
type Query = Parameters<Magdex['search']>[0]

const hashOf = (c: string): string => c.repeat(40)
const torrent = (c: string, checked: number): Torrent => ({ hash: hashOf(c), name: `Example.${c}.1080p.x264`, size: 1000, files: 1, category: 5040, swarm: { seeders: 7, leechers: 1 }, added: 1, checked, contents: null, hashV2: null })

/** A stand-in for the package that records what was opened and closed, and can be made to hang or fail. */
function fakeMagdex ({ openError, hold = false, items = [] }: { openError?: Error, hold?: boolean, items?: Torrent[] } = {}) {
  const log: string[] = []
  const queries: Query[] = []
  const refreshed: string[][] = []
  const titleDays: number[] = []
  const saveIntervals: number[] = []
  const releases: Array<() => void> = []
  let loads = 0
  let open = 0
  let most = 0
  let fail: (err: Error) => void = () => {}
  let search: Magdex['search'] = () => Promise.resolve({ items, hasMore: false })
  const load: LoadMagdex = () => {
    loads++
    return Promise.resolve({
      async openMagdex () {
        log.push('opening')
        if (hold) await new Promise<void>(resolve => { releases.push(resolve) })
        if (openError) throw openError
        most = Math.max(most, ++open)
        log.push('opened')
        return {
          search: q => { queries.push(q); return search(q) },
          get: () => Promise.resolve(null),
          status: () => Promise.resolve({ torrents: 1234, crawler: null, titles: null }),
          activity: () => ({ crawler: null, titles: false }),
          hasTitles: () => Promise.resolve(false),
          browse: () => Promise.resolve({ items: [], hasMore: false }),
          titleCounts: () => Promise.resolve({ genres: [], years: [], resolutions: [] }),
          title: () => Promise.resolve(null),
          latest: () => Promise.resolve([]),
          setTitles: days => { titleDays.push(days) },
          setSaveInterval: seconds => { saveIntervals.push(seconds) },
          refresh: hashes => { refreshed.push(hashes) },
          failed: new Promise<never>((_resolve, reject) => { fail = reject }),
          async close () {
            await tick()
            open--
            log.push('closed')
          },
        }
      },
    })
  }
  return {
    load,
    log,
    queries,
    refreshed,
    titleDays,
    saveIntervals,
    get loads () { return loads },
    get open () { return open },
    get most () { return most },
    release: () => { for (const release of releases.splice(0)) release() },
    fail: (err: Error) => fail(err),
    onSearch: (fn: Magdex['search']) => { search = fn },
  }
}

/** Lets the queued starts and stops run. */
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await tick() }
const signal = (): AbortSignal => new AbortController().signal
const service = (load: LoadMagdex, options: Partial<MagdexOptions> = {}) => createMagdexService({ dataDir: 'unused', load, ...options })

test('while off, the package is never loaded and nothing shows', async () => {
  const fake = fakeMagdex()
  const magdex = service(fake.load)
  magdex.setEnabled(false)
  await settle()
  assert.equal(magdex.source(), null)
  assert.equal(await magdex.check(), null)
  assert.deepEqual(await magdex.resources(), [])
  await magdex.close()
  assert.equal(fake.loads, 0)
})

test('results become releases; old seeder counts are refreshed; cat becomes categories', async () => {
  const fake = fakeMagdex({ items: [torrent('a', 0), torrent('b', Date.now() / 1000 - 3600)] })
  const magdex = service(fake.load)
  magdex.setEnabled(true)
  await settle()
  const found = await magdex.source()!.search('example', { cat: '5000,2040,nope', signal: signal() })
  assert.deepEqual(fake.queries[0], { text: 'example', categories: [5000, 2040], sort: 'seeders', limit: 100, offset: 0 })
  assert.deepEqual(found.map(r => [r.infoHash, r.seeders, r.size, r.sources]), [[hashOf('a'), 7, 1000, ['Built-in index']], [hashOf('b'), 7, 1000, ['Built-in index']]])
  assert.match(found[0]!.magnet!, /^magnet:\?xt=urn:btih:a{40}&dn=/)
  assert.ok(found[0]!.badges.includes('1080p'))
  assert.deepEqual(fake.refreshed, [[hashOf('a')]])
  await magdex.source()!.search('example', { signal: signal() })
  assert.deepEqual(fake.queries[1]?.categories, [])
  assert.deepEqual(await magdex.check(), { level: 'ok', value: '1,234 torrents' })
  assert.deepEqual((await magdex.resources()).map(r => [r.id, r.used]), [['magdexSize', 0], ['magdexTorrents', 1234]])
  await magdex.close()
  assert.equal(fake.open, 0)
})

test('the save interval is passed on when the index opens and when it changes', async () => {
  const fake = fakeMagdex()
  const magdex = service(fake.load)
  magdex.setSaveInterval(300)
  magdex.setEnabled(true)
  await settle()
  magdex.setSaveInterval(10)
  assert.deepEqual(fake.saveIntervals, [300, 10])
  assert.deepEqual(fake.log, ['opening', 'opened'])
  await magdex.close()
})

test('Explore is filled from here only while IMDb\'s titles are wanted, and changing that restarts nothing', async () => {
  const fake = fakeMagdex()
  const magdex = service(fake.load)
  magdex.setTitles(30)
  assert.equal(magdex.browser(), null, 'the index is off')
  magdex.setEnabled(true)
  await settle()
  assert.ok(magdex.browser())
  magdex.setTitles(7)
  magdex.setTitles(0)
  assert.equal(magdex.browser(), null)
  assert.equal(await magdex.checkTitles(), null)
  assert.ok(magdex.source(), 'search goes on')
  assert.deepEqual(fake.titleDays, [30, 7, 0])
  assert.deepEqual(fake.log, ['opening', 'opened'])
  await magdex.close()
})

test('a search gives up with its signal', async () => {
  const fake = fakeMagdex()
  fake.onSearch(() => new Promise(() => {}))
  const magdex = service(fake.load)
  magdex.setEnabled(true)
  await settle()
  const controller = new AbortController()
  const search = magdex.source()!.search('x', { signal: controller.signal })
  controller.abort(new DOMException('too slow', 'TimeoutError'))
  await assert.rejects(search, { name: 'TimeoutError' })
  await assert.rejects(magdex.source()!.search('x', { signal: controller.signal }), { name: 'TimeoutError' })
  await magdex.close()
})

test('quick toggling runs in order and never has two instances open', async () => {
  const fake = fakeMagdex({ hold: true })
  const magdex = service(fake.load)
  magdex.setEnabled(true)
  await settle()
  magdex.setEnabled(false)
  magdex.setEnabled(true)
  await assert.rejects(magdex.source()!.search('x', { signal: signal() }), new SourceError('still starting'))
  assert.equal((await magdex.check())?.value, 'Starting')
  fake.release()
  await settle()
  assert.deepEqual(fake.log, ['opening', 'opened'])
  magdex.setEnabled(false)
  magdex.setEnabled(true)
  magdex.setEnabled(false)
  magdex.setEnabled(true)
  await settle()
  fake.release()
  await settle()
  assert.equal(fake.most, 1)
  assert.equal(fake.open, 1)
  magdex.setEnabled(false)
  await settle()
  assert.equal(fake.open, 0)
  assert.equal(await magdex.check(), null)
  await magdex.close()
})

test('a failed start is reported and only retried after being toggled', async () => {
  const fake = fakeMagdex({ openError: new Error('database is corrupt') })
  const magdex = service(fake.load)
  magdex.setEnabled(true)
  await settle()
  await assert.rejects(magdex.source()!.search('x', { signal: signal() }), new SourceError('failed: database is corrupt'))
  const check = await magdex.check()
  assert.equal(check?.level, 'error')
  assert.equal(check?.message, 'database is corrupt')
  magdex.setEnabled(true)
  await settle()
  assert.equal(fake.loads, 1)
  magdex.setEnabled(false)
  magdex.setEnabled(true)
  await settle()
  assert.equal(fake.loads, 2)
  await magdex.close()
})

test('a later failure closes the index', async () => {
  const fake = fakeMagdex()
  const magdex = service(fake.load)
  magdex.setEnabled(true)
  await settle()
  fake.fail(new Error('disk is full'))
  await settle()
  assert.equal(fake.open, 0)
  assert.equal((await magdex.check())?.message, 'disk is full')
  await assert.rejects(magdex.source()!.search('x', { signal: signal() }), /failed: disk is full/)
  await magdex.close()
  assert.deepEqual(fake.log, ['opening', 'opened', 'closed'])
})

test('close() while starting closes what opens, and gives up on a start that hangs', async () => {
  const fake = fakeMagdex({ hold: true })
  const magdex = service(fake.load)
  magdex.setEnabled(true)
  await settle()
  const closing = magdex.close()
  fake.release()
  await closing
  assert.deepEqual(fake.log, ['opening', 'opened', 'closed'])
  magdex.setEnabled(true)
  assert.equal(magdex.source(), null, 'stays closed')

  const stuck = fakeMagdex({ hold: true })
  const hanging = service(stuck.load, { closeTimeoutMs: 20 })
  hanging.setEnabled(true)
  await settle()
  await hanging.close()
  stuck.release()
  await settle()
  assert.equal(stuck.open, 0, 'closed once it did open')
})

const GB = 1024 ** 3
/** A 100 GB disk, so the headroom to resume with is 1 GB above the 2 GB minimum. */
function fakeDisk (free: number) {
  const disk = { free, broken: false }
  return {
    disk,
    options: {
      minFreeBytes: () => 2 * GB,
      readDisk: () => disk.broken ? Promise.reject(new Error('statfs failed')) : Promise.resolve({ free: disk.free, size: 100 * GB }),
    },
  }
}

/** Advances to the next disk check and lets it run. */
async function minute (t: TestContext): Promise<void> {
  t.mock.timers.tick(60_000)
  await settle()
}

test('low on space at start, the index is not loaded until there is room again', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const fake = fakeMagdex()
  const { disk, options } = fakeDisk(1 * GB)
  const magdex = service(fake.load, options)
  magdex.setEnabled(true)
  await settle()
  assert.equal(fake.loads, 0)
  await assert.rejects(magdex.source()!.search('x', { signal: signal() }), /Not enough free disk space.*2 GB/)
  const check = await magdex.check()
  assert.deepEqual([check?.level, check?.value], ['warn', 'Paused'])
  assert.deepEqual((await magdex.resources()).map(r => r.id), ['magdexSize'])
  disk.free = 2.5 * GB // above the minimum, but without the headroom
  await minute(t)
  assert.equal(fake.loads, 0)
  disk.free = 3 * GB
  await minute(t)
  assert.equal(fake.open, 1)
  assert.equal((await magdex.check())?.level, 'ok')
  await magdex.close()
})

test('a running index stops when space runs low and starts again by itself', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const fake = fakeMagdex()
  const { disk, options } = fakeDisk(2.5 * GB)
  const magdex = service(fake.load, options)
  magdex.setEnabled(true)
  await settle()
  assert.equal(fake.open, 1, 'the headroom only matters after stopping')
  disk.broken = true
  await minute(t)
  assert.equal(fake.open, 1, 'a failed reading changes nothing')
  disk.broken = false
  disk.free = 1.9 * GB
  await minute(t)
  assert.equal(fake.open, 0)
  disk.broken = true
  await minute(t)
  assert.equal(fake.open, 0)
  disk.broken = false
  disk.free = 4 * GB
  await minute(t)
  assert.equal(fake.open, 1)
  assert.deepEqual(fake.log, ['opening', 'opened', 'closed', 'opening', 'opened'])
  assert.equal(fake.most, 1)
  await magdex.close()
})

test('turned off or closed while low on space, it stays stopped', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  for (const stop of ['off', 'close']) {
    const fake = fakeMagdex()
    const { disk, options } = fakeDisk(1 * GB)
    const magdex = service(fake.load, options)
    magdex.setEnabled(true)
    await settle()
    if (stop === 'off') magdex.setEnabled(false)
    else await magdex.close()
    disk.free = 10 * GB
    await minute(t)
    assert.equal(fake.loads, 0, stop)
    assert.equal(await magdex.check(), null, stop)
    await magdex.close()
  }
})
