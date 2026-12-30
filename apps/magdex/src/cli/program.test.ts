import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { Magdex, MagdexOptions } from 'magdex'
import type { Library } from './command.ts'
import { duration } from './command.ts'
import { runCli } from './program.ts'
import type { CliRuntime } from './runtime.ts'

const CRAWLER = { sent: 0, received: 0, sampled: 0, unknown: 0, lookups: 0, withPeers: 0, fetched: 0, added: 0, failed: 0, refreshed: 0, seenAgain: 0, recounted: 0, revived: 0, blocked: 0 }

/** An index with 100 torrents that saves what it found when it is closed. */
function fakeLibrary () {
  let fail!: (error: Error) => void
  let closed!: () => void
  const failed = new Promise<never>((_resolve, reject) => { fail = reject })
  failed.catch(() => {})
  const state = {
    crawler: { ...CRAWLER },
    opened: [] as MagdexOptions[],
    merged: [] as unknown[][],
    closes: 0,
    closeError: null as Error | null,
    /** Set by a test to keep `close` from finishing. */
    holdClose: null as Promise<void> | null,
    fail,
    release: () => closed(),
    hold () { state.holdClose = new Promise(resolve => { closed = resolve }) },
  }
  const magdex: Partial<Magdex> = {
    status: async () => await Promise.resolve({ torrents: 100, crawler: state.crawler, titles: null }),
    activity: () => ({ crawler: { ...state.crawler }, titles: false }),
    failed,
    async close () {
      state.closes++
      await state.holdClose
      if (state.closeError) throw state.closeError
      state.crawler.added = state.crawler.fetched - state.crawler.blocked
    },
  }
  const library: Library = {
    async openMagdex (options) {
      state.opened.push(options)
      return await Promise.resolve(magdex as Magdex)
    },
    async mergeIndex (target, source, onProgress) {
      state.merged.push([target, source])
      if (source === 'missing.db') throw new Error('there is no missing.db')
      onProgress?.(0, 2000)
      onProgress?.(1000, 2000)
      return await Promise.resolve({ read: 2000, added: 1500, counted: 20, filesAdded: 3 })
    },
    async importBitmagnet (_target, input) {
      let read = 0
      for await (const chunk of input) read += chunk.length
      return { read, added: 1, malformed: 0 }
    },
    async importBitmagnetFiles (_target, input) {
      let read = 0
      for await (const chunk of input) read += chunk.length
      return { read, torrents: 1, malformed: 0 }
    },
  }
  return Object.assign(state, { library })
}

function start (argv: string[], { env = {}, tty = false, fake = fakeLibrary(), stdin = [] as string[] } = {}) {
  const written = { stdout: '', stderr: '' }
  const signals = new EventEmitter()
  const ended: string[] = []
  const rt: CliRuntime = {
    env,
    stdin: (async function * () { for (const text of stdin) yield await Promise.resolve(Buffer.from(text)) })(),
    stdout: { write: text => { written.stdout += text } },
    stderr: { write: text => { written.stderr += text }, isTTY: tty, columns: 60 },
    signals,
    end: signal => { ended.push(signal) },
    version: '1.2.3',
  }
  const code = runCli(argv, rt, async () => await Promise.resolve(fake.library))
  return { written, signals, ended, fake, code, signal: (name: string) => signals.emit(name, name) }
}

async function run (...args: Parameters<typeof start>) {
  const started = start(...args)
  return { ...started, code: await started.code }
}

/** Lets a started command get to where it waits. */
async function settle (): Promise<void> {
  for (let i = 0; i < 20; i++) await turn()
}

const mockClock = (t: TestContext): void => t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })

async function freePort (): Promise<number> {
  const server = net.createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}

test('help and the version go to stdout and open nothing', async () => {
  const help = await run(['--help'])
  assert.equal(help.code, 0)
  assert.equal(help.written.stderr, '')
  const names = [...help.written.stdout.matchAll(/^ {2}([a-z][a-z-]*) /gm)].map(match => match[1]!)
  assert.deepEqual(names, ['serve', 'fill', 'merge', 'import', 'import-files'])
  for (const name of names) {
    for (const flag of ['--help', '-h']) {
      const own = await run([name, flag])
      assert.equal(own.code, 0)
      assert.match(own.written.stdout, new RegExp(`^Usage: magdex \\[?${name}\\b`))
      assert.equal(own.fake.opened.length, 0)
    }
  }
  assert.deepEqual((await run(['--version'])).written, { stdout: '1.2.3\n', stderr: '' })
})

test('a mistake in the arguments or settings exits 1, points to --help and opens nothing', async () => {
  const wrong: Array<[string[], RegExp, Record<string, string>?]> = [
    [['nonsense'], /unknown command 'nonsense'\nRun magdex --help/],
    [['toString'], /unknown command 'toString'/],
    [['--nonsense'], /Unknown option '--nonsense'\nRun magdex --help/],
    [['fill', '--nonsense'], /Unknown option '--nonsense'\nRun magdex fill --help/],
    [['fill', 'extra'], /unexpected argument 'extra'/],
    [['fill', '--data-dir='], /--data-dir needs a value/],
    [['merge'], /<index.db> is missing\nRun magdex merge --help/],
    [['merge', 'a.db', 'b.db'], /unexpected argument 'b.db'/],
    ...['0', '2001', '1.5', '-5', 'many', ''].map((value): [string[], RegExp] => [['fill', `--connections=${value}`], /--connections/]),
    ...['0s', '12', '5w', '1.5h', '-1h', '1h30m', 'h', ''].map((value): [string[], RegExp] => [['fill', `--for=${value}`], /--for/]),
    [['fill'], /CACHE_MB must be a whole number from 1 to 4096/, { CACHE_MB: 'x' }],
    [['serve'], /PORT must be a whole number/, { PORT: '70000' }],
  ]
  for (const [argv, message, env = {}] of wrong) {
    const { code, written, fake } = await run(argv, { env })
    assert.equal(code, 1, argv.join(' '))
    assert.match(written.stderr, message)
    assert.match(written.stderr, /--help for usage\.\n$/)
    assert.equal(written.stdout, '')
    assert.equal(fake.opened.length + fake.merged.length, 0)
  }
})

test('fill passes on its options, and only the settings that are set', async () => {
  const plain = start(['fill'])
  await settle()
  plain.signal('SIGTERM')
  assert.equal(await plain.code, 0)
  assert.deepEqual(plain.fake.opened, [{ dataDir: 'data', cacheMb: 64, connections: 600, bulk: true }])

  const env = { DATA_DIR: 'ignored', CACHE_MB: '8', CRAWL_PACKETS_PER_SECOND: '500', SAVE_INTERVAL_S: '30' }
  const set = start(['fill', '--connections', '2000', '--data-dir', 'other'], { env })
  await settle()
  set.signal('SIGTERM')
  await set.code
  assert.match(set.written.stderr, /over 2000 connections and at most 500 packets\/s;/)
  assert.deepEqual(set.fake.opened, [{ dataDir: 'other', cacheMb: 8, connections: 2000, bulk: true, packetsPerSecond: 500, saveIntervalS: 30 }])
})

test('a stop signal ends fill with exit 0 and counts what was saved last', async () => {
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const { fake, written, signals, signal, code, ended } = start(['fill', '--json'])
    await settle()
    Object.assign(fake.crawler, { fetched: 12, blocked: 2, added: 3 })
    signal(name)
    signal(name) // As npx does
    assert.equal(await code, 0)
    assert.equal(fake.closes, 1)
    assert.deepEqual(ended, [])
    assert.deepEqual(JSON.parse(written.stdout), { seconds: 0, added: 10, torrents: 110, blocked: 2 })
    assert.match(written.stderr, /^filling data, which has 100 torrents, over 600 connections/)
    assert.equal(signals.eventNames().length, 0)
  }
})

test('a second signal ends fill at once', async t => {
  mockClock(t)
  const { fake, signal, code, ended } = start(['fill'])
  await settle()
  fake.hold()
  signal('SIGINT')
  await settle()
  assert.deepEqual(ended, [])
  t.mock.timers.tick(1000)
  signal('SIGTERM')
  assert.deepEqual(ended, ['SIGTERM'])
  fake.release()
  await code
})

test('fill --for stops by itself, also after more than a timer can wait', async t => {
  // Only the clock jumps: ticking through 30 days takes minutes
  t.mock.timers.enable({ apis: ['setInterval'] })
  let now = 1_000_000
  t.mock.method(Date, 'now', () => now)
  const { fake, written, code } = start(['fill', '--for', '30d'])
  await settle()
  fake.crawler.fetched = 1234
  now += 30 * 86_400_000 - 1
  t.mock.timers.tick(1000)
  await settle()
  assert.equal(fake.closes, 0)
  now += 1
  t.mock.timers.tick(1000)
  assert.equal(await code, 0)
  assert.equal(written.stdout, 'added 1,234 torrents in 30d 0h; the index has 1,334, and the safety filter blocked 0\n')
})

test('fill shows a line a minute, with the pace of the last two', async t => {
  mockClock(t)
  const { fake, written, signal, code } = start(['fill'])
  await settle()
  for (let second = 1; second <= 300; second++) {
    // Twice as fast from the fourth minute
    fake.crawler.fetched += second > 180 ? 20 : 10
    fake.crawler.sent += 100
    t.mock.timers.tick(1000)
  }
  signal('SIGTERM')
  await code
  const lines = written.stderr.split('\n').slice(1, -2)
  assert.equal(lines.length, 5)
  assert.equal(lines[0], '1m 0s: 600 found, 0 saved, 600 new/min, 6,000 queries/min')
  assert.equal(lines[4], '5m 0s: 4,200 found, 0 saved, 1,200 new/min, 6,000 queries/min')
})

test('on a terminal fill rewrites one line that fits, and takes it away', async t => {
  mockClock(t)
  const { written, signal, code } = start(['fill'], { tty: true })
  await settle()
  t.mock.timers.tick(1000)
  t.mock.timers.tick(1000)
  signal('SIGTERM')
  await code
  assert.ok(!written.stderr.includes('\n'))
  const lines = written.stderr.split('\r\x1b[K').slice(1)
  assert.equal(lines.length, 5)
  assert.ok(lines.every(line => line.length < 60))
  assert.match(lines[2]!, /^2s: 0 found/)
  assert.equal(lines[4], '')
})

test('a failure of the index or crawler ends fill with exit 1 after saving', async () => {
  const { fake, written, code } = start(['fill', '--json'])
  await settle()
  fake.crawler.fetched = 7
  fake.fail(new Error('the index worker exited with code 1'))
  assert.equal(await code, 1)
  assert.equal(fake.closes, 1)
  assert.equal(written.stdout, '')
  assert.match(written.stderr, /\nthe index worker exited with code 1; 7 new torrents were saved\n$/)
  assert.doesNotMatch(written.stderr, /--help|\n {4}at /)

  const unsaved = start(['fill'])
  await settle()
  unsaved.fake.closeError = new Error('disk full')
  unsaved.signal('SIGINT')
  assert.equal(await unsaved.code, 1)
  assert.match(unsaved.written.stderr, /disk full; 0 new torrents were saved\n$/)
})

test('merge passes on the file and prints the result', async () => {
  const text = await run(['merge', 'other.db', '--data-dir', 'mine'], { env: { CACHE_MB: '32' } })
  assert.equal(text.code, 0)
  assert.deepEqual(text.fake.merged, [[{ dataDir: 'mine', cacheMb: 32 }, 'other.db']])
  assert.equal(text.written.stdout, 'read 2,000, added 1,500, updated the counts of 20, filled in the files of 3\n')
  assert.match(text.written.stderr, /^reading 2,000 torrents/)

  const json = await run(['merge', '--json', 'other.db'])
  assert.deepEqual(json.fake.merged, [[{ dataDir: 'data' }, 'other.db']])
  assert.deepEqual(JSON.parse(json.written.stdout), { read: 2000, added: 1500, counted: 20, filesAdded: 3 })

  const refused = await run(['merge', 'missing.db'])
  assert.equal(refused.code, 1)
  assert.deepEqual(refused.written, { stdout: '', stderr: 'there is no missing.db\n' })
})

test('import and import-files read stdin and leave signals alone', async () => {
  const torrents = await run(['import'], { stdin: ['ab', 'c'] })
  assert.equal(torrents.written.stdout, 'read 3, added 1, skipped 0 malformed\n')
  const files = await run(['import-files'], { stdin: ['abcd'] })
  assert.equal(files.written.stdout, 'read 4 files, added them to 1 torrents, skipped 0 malformed\n')
  assert.deepEqual(JSON.parse((await run(['import', '--json'], { stdin: ['a'] })).written.stdout), { read: 1, added: 1, malformed: 0 })

  const pending = start(['import'], { stdin: ['a'] })
  assert.deepEqual(pending.signals.eventNames(), [])
  await pending.code
})

test('serving is the default, with today\'s settings', async () => {
  for (const argv of [[], ['serve']]) {
    const port = await freePort()
    const { fake, written, signal, code } = start(argv, { env: { HOST: '127.0.0.1', PORT: String(port), CRAWL: 'false' } })
    while (!written.stdout) await turn()
    assert.equal(written.stdout, `listening on 127.0.0.1:${port}\n`)
    assert.deepEqual(fake.opened, [{ dataDir: 'data', cacheMb: 8, crawl: false, packetsPerSecond: 150, saveIntervalS: 60 }])
    const status = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json() as { version: string }
    assert.equal(status.version, '1.2.3')
    signal('SIGTERM')
    assert.equal(await code, 0)
    assert.equal(fake.closes, 1)
  }
})

test('serve closes the index when the port is taken or the index fails', async t => {
  const taken = net.createServer().listen(0, '127.0.0.1')
  t.after(() => taken.close())
  await once(taken, 'listening')
  const busy = await run([], { env: { HOST: '127.0.0.1', PORT: String((taken.address() as AddressInfo).port) } })
  assert.equal(busy.code, 1)
  assert.equal(busy.fake.closes, 1)
  assert.match(busy.written.stderr, /^listen EADDRINUSE.*\n$/)

  const broken = start([], { env: { HOST: '127.0.0.1', PORT: String(await freePort()) } })
  while (!broken.written.stdout) await turn()
  broken.fake.fail(new Error('the index is gone'))
  assert.equal(await broken.code, 1)
  assert.equal(broken.written.stderr, 'the index is gone\n')
})

test('durations have their two largest units', () => {
  assert.deepEqual([0.4, 59.9, 61, 3600, 90_061].map(duration), ['0s', '59s', '1m 1s', '1h 0m', '1d 1h'])
})

test('the program itself serves without arguments and exits 0 on SIGTERM', async t => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'magdex-cli-'))
  t.after(() => rmSync(dataDir, { recursive: true }))
  const port = await freePort()
  // Run as npx does, through the shebang and the executable bit
  const child = spawn(fileURLToPath(new URL('../main.ts', import.meta.url)), [], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, CRAWL: 'false' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => child.kill('SIGKILL'))
  const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(20_000) }) as [Buffer]
  assert.equal(line.toString(), `listening on 127.0.0.1:${port}\n`)
  assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200)
  child.kill('SIGTERM')
  assert.deepEqual(await once(child, 'exit'), [0, null])
})
