import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRuntimeFigures } from './runtime-figures.ts'

type Counts = NonNullable<ReturnType<Parameters<typeof createRuntimeFigures>[0]['crawler']>>
const counts = (sent: number): Counts => ({ sent, received: sent / 2, lookups: 0, withPeers: 0, fetched: 0, failed: 0, refreshed: 0, seenAgain: 0, recounted: sent / 10, revived: 0, blocked: 0 })

function setup (available = 4) {
  const state = { at: 0, cpu: 0, full: 0, sent: null as number | null, working: false }
  const figures = createRuntimeFigures({
    now: () => state.at,
    available,
    cpuUsage: () => ({ user: state.cpu, system: 0 }),
    fullCollections: () => state.full,
    crawler: () => state.sent === null ? null : counts(state.sent),
    working: () => state.working,
  })
  /** Lets time pass at this many cores, sampling every 10 s; `each` runs before every sample. */
  function run (minutes: number, cores: number, each: () => void = () => {}): void {
    for (let i = 0; i < minutes * 6; i++) {
      state.at += 10_000
      state.cpu += cores * 10_000_000
      each()
      figures.sample()
    }
  }
  return { state, figures, run }
}

test('rates are averages of the last five minutes, and unknown before there are two samples', () => {
  const { state, figures, run } = setup()
  assert.equal(figures.figures().cpuCores, null)
  assert.equal(figures.figures().fullCollectionsPerMin, null)
  run(10, 2)
  run(5, 0.5, () => { state.full++ })
  const now = figures.figures()
  assert.equal(now.windowS, 300)
  assert.equal(now.cpuCores, 0.5)
  assert.equal(now.fullCollectionsPerMin, 6)
  assert.equal(now.crawler, null)
  assert.ok(now.heapUsedBytes > 0 && now.heapUsedBytes < now.heapLimitBytes && now.youngBytes > 0 && now.residentBytes > now.heapUsedBytes)
})

test('crawler rates cover only the time it ran, through a restart', () => {
  const { state, figures, run } = setup()
  run(2, 0)
  state.sent = 0
  figures.sample()
  run(1, 0, () => { state.sent! += 100 })
  assert.equal(Math.round(figures.figures().crawler!.queries), 600)
  state.sent = 0 // started again between two samples
  run(1, 0, () => { state.sent! += 100 })
  assert.equal(Math.round(figures.figures().crawler!.queries), 600)
  assert.equal(Math.round(figures.figures().crawler!.replies), 300)
  assert.equal(Math.round(figures.figures().crawler!.recounted), 60)
  state.sent = null
  run(1, 0)
  assert.equal(figures.figures().crawler, null)
})

test('a container limited to less than a core is busy when it uses most of that', () => {
  const { figures, run } = setup(0.5)
  run(11, 0.3)
  assert.equal(figures.check(), null)
  run(11, 0.45)
  assert.equal(figures.check()?.level, 'warn')
  assert.equal(figures.figures().availableCores, 0.5)
})

test('warns only after ten busy minutes with nothing to do, until it stops', () => {
  const { state, figures, run } = setup()
  run(9, 1.9)
  assert.equal(figures.check(), null)
  run(1, 1.9)
  assert.equal(figures.check()?.level, 'warn')
  assert.equal(figures.check()?.value, '1.9 cores')
  run(2, 0.1)
  assert.equal(figures.check(), null, 'it stopped')

  run(11, 1.9)
  assert.ok(figures.check())
  state.working = true
  run(1, 1.9)
  state.working = false
  run(8, 1.9)
  assert.equal(figures.check(), null, 'something played a while ago')
  run(3, 1.9)
  assert.ok(figures.check())
  run(11, 0.5)
  assert.equal(figures.check(), null, 'matching titles or crawling')
})
