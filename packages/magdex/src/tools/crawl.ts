// Crawls the real DHT for a while and prints counts: `node packages/magdex/src/tools/crawl.ts 90`, or `… 90 600` with 600 connections.
import { startCrawler } from '../crawler.ts'

const seconds = Number(process.argv[2]) || 60
const connections = Number(process.argv[3]) || 60
const warmup = Math.min(30, seconds / 3)

let withSwarm = 0
const crawler = startCrawler({
  connections,
  unknown: hashes => Promise.resolve(hashes),
  found (item) {
    if (item.type === 'torrent' && item.swarm) withSwarm++
    return Promise.resolve()
  },
})

const started = performance.now()
const elapsed = (): number => (performance.now() - started) / 1000
const cpu = (): number => {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1e6
}
const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`
/** maxRSS is in KiB. */
const peak = (): number => process.resourceUsage().maxRSS * 1024

function report (): void {
  const counts = Object.entries(crawler.stats).map(([name, value]) => `${name} ${value}`).join(' ')
  console.log(`${elapsed().toFixed(0).padStart(3)}s ${counts} | cpu ${cpu().toFixed(2)} s rss ${megabytes(process.memoryUsage.rss())} peak ${megabytes(peak())}`)
}

let atWarmup: { time: number, fetched: number, cpu: number } | undefined
const warm = setTimeout(() => { atWarmup = { time: elapsed(), fetched: crawler.stats.fetched, cpu: cpu() } }, warmup * 1000)
const ticker = setInterval(report, 10_000)
const end = setTimeout(() => { finish().catch(fail) }, seconds * 1000)

async function finish (): Promise<void> {
  clearInterval(ticker)
  clearTimeout(warm)
  clearTimeout(end)
  report()
  const { fetched } = crawler.stats
  console.log(`overall: ${(fetched * 60 / elapsed()).toFixed(1)} torrents/minute`)
  if (atWarmup) {
    const span = elapsed() - atWarmup.time
    console.log(`after ${atWarmup.time.toFixed(0)}s warm-up: ${((fetched - atWarmup.fetched) * 60 / span).toFixed(1)} torrents/minute, ${((cpu() - atWarmup.cpu) * 100 / span).toFixed(1)}% of one core`)
  }
  console.log(`with swarm counts: ${withSwarm} of ${fetched} torrents`)
  await crawler.stop()
}

// The process then ends by itself, which shows that stop() leaves nothing behind.
crawler.done.catch(fail)

function fail (error: unknown): void {
  console.error(error)
  process.exit(1)
}
