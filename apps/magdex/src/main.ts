// The standalone server. `node src/main.ts import` and `import-files` read an export from stdin instead (see the README).
import { readFileSync } from 'node:fs'
import { importBitmagnet, importBitmagnetFiles, openMagdex } from 'magdex'
import { createServer } from './http.ts'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }

function numberSetting (name: string, fallback: number, max: number): number {
  const value = process.env[name]
  if (!value) return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1 || number > max) throw new Error(`${name} must be a whole number from 1 to ${max}`)
  return number
}

const dataDir = process.env.DATA_DIR || 'data'
const cacheMb = numberSetting('CACHE_MB', 8, 4096)

async function serve (): Promise<void> {
  const host = process.env.HOST || '0.0.0.0'
  const port = numberSetting('PORT', 3333, 65535)
  const stopped = new Promise<void>(resolve => {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => resolve())
  })
  const magdex = await openMagdex({
    dataDir,
    cacheMb,
    crawl: process.env.CRAWL !== 'false',
    packetsPerSecond: numberSetting('CRAWL_PACKETS_PER_SECOND', 150, 10_000),
    saveIntervalS: numberSetting('SAVE_INTERVAL_S', 60, 3600),
  })
  const server = createServer({ ...magdex, status: async () => ({ version, ...await magdex.status() }) })
  const failed = new Promise<never>((_resolve, reject) => { server.once('error', reject) })
  server.listen(port, host, () => console.log(`listening on ${host}:${port}`))
  try {
    await Promise.race([stopped, failed, magdex.failed])
  } finally {
    server.close()
    server.closeAllConnections()
    await magdex.close()
  }
}

async function importStdin (): Promise<void> {
  const { read, added, malformed } = await importBitmagnet({ dataDir, cacheMb }, process.stdin)
  console.log(`read ${read}, added ${added}, skipped ${malformed} malformed`)
}

async function importFilesStdin (): Promise<void> {
  const { read, torrents, malformed } = await importBitmagnetFiles({ dataDir, cacheMb }, process.stdin)
  console.log(`read ${read} files, added them to ${torrents} torrents, skipped ${malformed} malformed`)
}

const command = process.argv[2]
if (command === undefined) await serve()
else if (command === 'import') await importStdin()
else if (command === 'import-files') await importFilesStdin()
else throw new Error(`unknown command ${command}; use no command to serve, import or import-files`)
