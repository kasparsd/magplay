import { createServer } from '../../http.ts'
import { cacheMbOf, dataDirOf, numberSetting } from '../command.ts'
import type { Command } from '../command.ts'

export const serve: Command = {
  help: `Usage: magdex [serve] [options]

Crawls the DHT into the index and serves the API until it is stopped.

Options:
  --data-dir <dir>            Folder of index.db (default: DATA_DIR, or data)
  -h, --help                  Show this

Environment:
  HOST, PORT                  Where it listens (default: 0.0.0.0, 3333)
  CACHE_MB                    SQLite's page cache (default: 8)
  CRAWL                       false only serves searches
  CRAWL_PACKETS_PER_SECOND    Limit on outgoing DHT packets (default: 150)
  SAVE_INTERVAL_S             How often new torrents are saved (default: 60)
`,
  async run (rt, values, _args, library) {
    const host = rt.env.HOST || '0.0.0.0'
    const port = numberSetting(rt, 'PORT', 65535) ?? 3333
    const options = {
      dataDir: dataDirOf(rt, values),
      cacheMb: cacheMbOf(rt) ?? 8,
      crawl: rt.env.CRAWL !== 'false',
      packetsPerSecond: numberSetting(rt, 'CRAWL_PACKETS_PER_SECOND', 10_000) ?? 150,
      saveIntervalS: numberSetting(rt, 'SAVE_INTERVAL_S', 3600) ?? 60,
    }
    const stopped = new Promise<void>(resolve => {
      for (const signal of ['SIGTERM', 'SIGINT']) rt.signals.once(signal, () => resolve())
    })
    const { openMagdex } = await library()
    const magdex = await openMagdex(options)
    const server = createServer({ ...magdex, status: async () => ({ version: rt.version, ...await magdex.status() }) })
    const failed = new Promise<never>((_resolve, reject) => { server.once('error', reject) })
    server.listen(port, host, () => rt.stdout.write(`listening on ${host}:${port}\n`))
    try {
      await Promise.race([stopped, failed, magdex.failed])
    } finally {
      server.close()
      server.closeAllConnections()
      await magdex.close()
    }
  },
}
