import type { MagdexActivity } from 'magdex'
import { cacheMbOf, count, dataDirOf, duration, given, messageOf, numberSetting, printResult, UsageError, wholeNumber } from '../command.ts'
import type { Command } from '../command.ts'
import { createProgress } from '../progress.ts'

const UNITS = { s: 1, m: 60, h: 3600, d: 86_400 }
/** Seconds the pace is measured over. */
const PACE_WINDOW = 120
/** npx passes on a Ctrl+C that the terminal has sent us too, so one key press arrives twice. */
const SAME_SIGNAL_MS = 500
/** SIGHUP is a closed terminal or a lost SSH connection. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

function seconds (value: string): number {
  const [, digits, unit] = /^(\d{1,9})([smhd])$/.exec(value) ?? []
  if (!Number(digits)) throw new UsageError('--for must be a time such as 90s, 30m, 12h or 2d')
  return Number(digits) * UNITS[unit as keyof typeof UNITS]
}

type Crawled = NonNullable<MagdexActivity['crawler']>

/** Describes the counts so far. What is found is saved in large batches, so the pace is that of finding. */
function paceLine (): (at: number, crawled: Crawled) => string {
  const samples: Array<{ at: number, found: number, sent: number }> = []
  return (at, { fetched, blocked, added, sent }) => {
    const found = fetched - blocked
    samples.push({ at, found, sent })
    while (samples.length > 2 && at - samples[1]!.at >= PACE_WINDOW) samples.shift()
    const from = samples[0]!
    const perMinute = (n: number): string => count(at > from.at ? Math.round(n * 60 / (at - from.at)) : 0)
    return `${duration(at)}: ${count(found)} found, ${count(added)} saved, ${perMinute(found - from.found)} new/min, ${perMinute(sent - from.sent)} queries/min`
  }
}

export const fill: Command = {
  help: `Usage: magdex fill [options]

Fills the index from the DHT much faster than serving does, and serves nothing.
Nothing else may have the index open, so stop the server first. Ctrl+C saves
what was found and ends it; a second one ends it at once. Run it again to continue.

Options:
  --connections <n>           Connections to peers at once, up to 2000 (default: 600).
                              Many can overload a home router
  --for <time>                Stop after 90s, 30m, 12h or 2d (default: at Ctrl+C)
  --data-dir <dir>            Folder of index.db (default: DATA_DIR, or data)
  --json                      Print the result as JSON
  -h, --help                  Show this

Environment:
  CACHE_MB                    SQLite's page cache (default: 64)
  CRAWL_PACKETS_PER_SECOND    Limit on outgoing DHT packets (default: 2.5 per connection)
  SAVE_INTERVAL_S             How often new torrents are saved (default: 300)
`,
  options: { json: { type: 'boolean' }, connections: { type: 'string' }, for: { type: 'string' } },
  async run (rt, values, _args, library) {
    const connections = values.connections === undefined ? 600 : wholeNumber('--connections', values.connections, 2000)
    const limit = values.for === undefined ? Infinity : seconds(values.for)
    const options = {
      dataDir: dataDirOf(rt, values),
      cacheMb: cacheMbOf(rt) ?? 64,
      connections,
      bulk: true,
      ...given({
        packetsPerSecond: numberSetting(rt, 'CRAWL_PACKETS_PER_SECOND', 10_000),
        saveIntervalS: numberSetting(rt, 'SAVE_INTERVAL_S', 3600),
      }),
    }
    const { openMagdex } = await library()
    const progress = createProgress(rt)

    let stop!: () => void
    const stopped = new Promise<void>(resolve => { stop = resolve })
    let firstSignal = 0
    const onSignal = (signal: NodeJS.Signals): void => {
      if (!firstSignal) {
        firstSignal = Date.now()
        stop()
      } else if (Date.now() - firstSignal >= SAME_SIGNAL_MS) rt.end(signal)
    }
    for (const signal of STOP_SIGNALS) rt.signals.on(signal, onSignal)

    let timer: NodeJS.Timeout | undefined
    try {
      const magdex = await openMagdex(options)
      const started = Date.now()
      const elapsed = (): number => (Date.now() - started) / 1000
      const crawled = (): Crawled => magdex.activity().crawler!
      let before = 0
      let failure: unknown
      try {
        before = (await magdex.status()).torrents
        progress.say(`filling ${options.dataDir}, which has ${count(before)} torrents, over ${connections} connections${options.packetsPerSecond ? ` and at most ${count(options.packetsPerSecond)} packets/s` : ''}; Ctrl+C saves and stops`)
        const line = paceLine()
        line(0, crawled())
        // Looks at the clock instead of waiting for the end: a timer can't wait longer than 24 days.
        timer = setInterval(() => {
          progress.update(line(elapsed(), crawled()))
          if (elapsed() >= limit) stop()
        }, 1000)
        await Promise.race([stopped, magdex.failed])
      } catch (error) {
        failure = error
      }
      clearInterval(timer)
      progress.say('saving what was found; Ctrl+C again stops at once')
      try {
        await magdex.close()
      } catch (error) {
        failure ??= error // What failed first says more
      }
      progress.clear()
      const { added, blocked } = crawled()
      if (failure) throw new Error(`${messageOf(failure)}; ${count(added)} new torrents were saved`, { cause: failure })
      const took = Math.round(elapsed())
      printResult(rt, values, { seconds: took, added, torrents: before + added, blocked },
        `added ${count(added)} torrents in ${duration(took)}; the index has ${count(before + added)}, and the safety filter blocked ${count(blocked)}`)
    } finally {
      for (const signal of STOP_SIGNALS) rt.signals.off(signal, onSignal)
    }
  },
}
