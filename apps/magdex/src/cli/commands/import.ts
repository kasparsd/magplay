// No signal handlers here or in merge.ts: they block, so a handler would only keep Ctrl+C from ending them.
import { cacheMbOf, dataDirOf, printResult } from '../command.ts'
import type { Command } from '../command.ts'

const help = (name: string, what: string): string => `Usage: magdex ${name} [options] < export

${what}
Nothing else may have the index open, so stop the server first. The README has the query for the export.

Options:
  --data-dir <dir>    Folder of index.db (default: DATA_DIR, or data)
  --json              Print the result as JSON
  -h, --help          Show this

Environment:
  CACHE_MB            SQLite's page cache (default: 8)
`

const options = { json: { type: 'boolean' } } as const

export const importTorrents: Command = {
  help: help('import', 'Adds the torrents of a BitMagnet export, read from stdin, to the index.'),
  options,
  async run (rt, values, _args, library) {
    const target = { dataDir: dataDirOf(rt, values), cacheMb: cacheMbOf(rt) ?? 8 }
    const result = await (await library()).importBitmagnet(target, rt.stdin)
    printResult(rt, values, result, `read ${result.read}, added ${result.added}, skipped ${result.malformed} malformed`)
  },
}

export const importFileNames: Command = {
  help: help('import-files', 'Adds the file names of a BitMagnet export, read from stdin, to torrents in the index.'),
  options,
  async run (rt, values, _args, library) {
    const target = { dataDir: dataDirOf(rt, values), cacheMb: cacheMbOf(rt) ?? 8 }
    const result = await (await library()).importBitmagnetFiles(target, rt.stdin)
    printResult(rt, values, result, `read ${result.read} files, added them to ${result.torrents} torrents, skipped ${result.malformed} malformed`)
  },
}
