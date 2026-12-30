// What magplay itself uses over the last minutes: processor, memory, full garbage collections and what the built-in
// index's crawler does. The Debug page shows it, and the status menu warns when magplay stays busy without a reason.
import type { DebugRuntime } from '@magplay/api-contract'
import { availableCores, growth, readMemory } from '@magplay/observability'
import type { CrawlerCounts } from '@magplay/observability'
import type { CheckResult } from './status.ts'

const MINUTE = 60_000
/** Rates on the Debug page are averages over this long. */
const WINDOW_MS = 5 * MINUTE
/** Busy for this long with nothing to do is a problem. */
const BUSY_MS = 10 * MINUTE
/** Cores. Crawling takes a tenth of one, so most of a core for this long is a fault on any host. */
const BUSY_CORES = 0.8
/** Timers run a little late, and never at the exact end of a window. */
const SLACK_MS = 15_000

interface Sample {
  at: number
  /** Microseconds. */
  cpu: number
  full: number
  crawler: CrawlerCounts | null
  working: boolean
}

export interface RuntimeFiguresOptions {
  fullCollections: () => number
  /** Null while the index is off. */
  crawler: () => CrawlerCounts | null
  /** Whether there is a reason to be busy: something plays, loads, converts or is matched. */
  working: () => boolean
  now?: () => number
  available?: number
  cpuUsage?: () => { user: number, system: number }
}

export interface RuntimeFigures {
  /** Records the counters; call it every 10 s or so. */
  sample: () => void
  figures: () => DebugRuntime
  /** The status check; null, which hides it, while there is nothing wrong. */
  check: () => CheckResult | null
}

const cores = (from: Sample, to: Sample): number => (to.cpu - from.cpu) / 1000 / (to.at - from.at)

export function createRuntimeFigures ({ fullCollections, crawler, working, now = () => performance.now(), cpuUsage = () => process.cpuUsage(), available = availableCores() }: RuntimeFiguresOptions): RuntimeFigures {
  const busy = BUSY_CORES * Math.min(1, available)
  /** Oldest first, never empty. */
  const samples: Sample[] = []

  function sample (): void {
    const { user, system } = cpuUsage()
    const at = now()
    samples.push({ at, cpu: user + system, full: fullCollections(), crawler: crawler(), working: working() })
    while (samples[0]!.at < at - BUSY_MS - SLACK_MS) samples.shift()
  }
  sample()

  const since = (ms: number): Sample[] => samples.filter(s => s.at >= samples.at(-1)!.at - ms)

  /** Averages only the time the crawler ran, which may have been started again meanwhile. */
  function crawlerRates (recent: Sample[]): DebugRuntime['crawler'] {
    let minutes = 0
    const rates = { queries: 0, replies: 0, lookups: 0, withPeers: 0, found: 0, metadataFailed: 0, seenAgain: 0, recounted: 0, revived: 0 }
    if (!recent.at(-1)!.crawler) return null
    for (let i = 1; i < recent.length; i++) {
      const [a, b] = [recent[i - 1]!, recent[i]!]
      if (!a.crawler || !b.crawler) continue
      minutes += (b.at - a.at) / MINUTE
      rates.queries += growth(a.crawler.sent, b.crawler.sent)
      rates.replies += growth(a.crawler.received, b.crawler.received)
      rates.lookups += growth(a.crawler.lookups, b.crawler.lookups)
      rates.withPeers += growth(a.crawler.withPeers, b.crawler.withPeers)
      rates.found += growth(a.crawler.fetched, b.crawler.fetched)
      rates.metadataFailed += growth(a.crawler.failed, b.crawler.failed)
      rates.seenAgain += growth(a.crawler.seenAgain, b.crawler.seenAgain)
      rates.recounted += growth(a.crawler.recounted, b.crawler.recounted)
      rates.revived += growth(a.crawler.revived, b.crawler.revived)
    }
    if (!minutes) return null
    for (const key of Object.keys(rates) as Array<keyof typeof rates>) rates[key] /= minutes
    return rates
  }

  return {
    sample,
    figures () {
      const recent = since(WINDOW_MS)
      const [first, last] = [recent[0]!, recent.at(-1)!]
      const measured = last.at > first.at
      return {
        windowS: Math.round((last.at - first.at) / 1000),
        cpuCores: measured ? cores(first, last) : null,
        availableCores: available,
        ...readMemory(),
        fullCollectionsPerMin: measured ? (last.full - first.full) / ((last.at - first.at) / MINUTE) : null,
        crawler: crawlerRates(recent),
      }
    },
    check () {
      const recent = since(BUSY_MS + SLACK_MS)
      const [first, last] = [recent[0]!, recent.at(-1)!]
      if (last.at - first.at < BUSY_MS - SLACK_MS || recent.some(s => s.working)) return null
      const used = cores(first, last)
      const minute = since(MINUTE + SLACK_MS)
      // Something that has since finished is no longer a problem
      if (used < busy || minute.length < 2 || cores(minute[0]!, last) < busy) return null
      return {
        level: 'warn',
        value: `${used.toFixed(1)} ${used.toFixed(1) === '1.0' ? 'core' : 'cores'}`,
        message: 'magplay has been busy for 10 minutes, though nothing is playing, loading or converting. Restarting it may help. If it happens again, report it with Copy diagnostics in Debug.',
        action: { label: 'Open Debug', href: '/settings#debug' },
      }
    },
  }
}
