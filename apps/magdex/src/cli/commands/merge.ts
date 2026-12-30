import { cacheMbOf, count, dataDirOf, given, printResult } from '../command.ts'
import type { Command } from '../command.ts'
import { createProgress } from '../progress.ts'

export const merge: Command = {
  help: `Usage: magdex merge <index.db> [options]

Adds the torrents of another index to this one. The other one is only read.
Nothing else may have this index open, so stop the server first. It can be
stopped with Ctrl+C and run again.

Options:
  --data-dir <dir>    Folder of the index.db to add to (default: DATA_DIR, or data)
  --json              Print the result as JSON
  -h, --help          Show this

Environment:
  CACHE_MB            SQLite's page cache
  SQLITE_TMPDIR       Where file words are sorted, when the default is too small
`,
  options: { json: { type: 'boolean' } },
  args: ['<index.db>'],
  async run (rt, values, [source = ''], library) {
    const target = { dataDir: dataDirOf(rt, values), ...given({ cacheMb: cacheMbOf(rt) }) }
    const { mergeIndex } = await library()
    const progress = createProgress(rt)
    let result
    try {
      result = await mergeIndex(target, source, (read, total) => {
        // Reading starts with a long silence
        if (read === 0) progress.say(`reading ${count(total)} torrents; sorting the words of their files first can take minutes`)
        else progress.update(`read ${count(read)} of ${count(total)} torrents`)
      })
    } finally {
      progress.clear()
    }
    printResult(rt, values, result, `read ${count(result.read)}, added ${count(result.added)}, updated the counts of ${count(result.counted)}, filled in the files of ${count(result.filesAdded)}`)
  },
}
