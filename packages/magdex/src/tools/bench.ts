// `node packages/magdex/src/tools/bench.ts <database> [export.tsv]`: imports the export when given one, then times a few searches.
import { createReadStream, statSync } from 'node:fs'
import { importTsv } from '../import.ts'
import { Store } from '../store.ts'
import type { SearchPage, SearchQuery } from '../types.ts'

const [path, tsv] = process.argv.slice(2)
if (!path) throw new Error('usage: bench.ts <database> [export.tsv]')

const peakRss = (): string => `peak RSS ${(process.resourceUsage().maxRSS / 1024).toFixed(1)} MiB`
const store = new Store(path, 16)
if (tsv) {
  const start = performance.now()
  const { read, added, malformed } = await importTsv(store, createReadStream(tsv), category => category)
  console.log(`imported ${added} of ${read} rows (${malformed} malformed) in ${((performance.now() - start) / 1000).toFixed(1)} s, ${peakRss()}`)
}
console.log(`${store.count()} torrents, ${(statSync(path).size / 1e6).toFixed(0)} MB`)

const queries: Array<[string, number[]]> = [
  ['ubuntu', []],
  ['big buck bunny', []],
  ['the', []],
  ['1080p', []],
  ['1080p', [5000]],
  ['the 1080p x265 2024', []],
  ['night of the living dead 1968', []],
  ['zxqvnotfound', []],
  ['a the of and', []],
  ['', []],
]
for (const sort of ['seeders', 'added'] as const) {
  for (const [text, categories] of queries) {
    const q: SearchQuery = { text, categories, sort, limit: 100, offset: 0 }
    const times: number[] = []
    let page: SearchPage = { items: [], hasMore: false }
    for (let i = 0; i < 5; i++) {
      const start = performance.now()
      page = store.search(q)
      times.push(performance.now() - start)
    }
    const first = times[0]!
    times.sort((a, b) => a - b)
    const top = page.items.slice(0, 3).map(t => t.swarm?.seeders ?? 0)
    console.log(`${sort} ${JSON.stringify(text)} [${categories.join()}]: ${page.items.length} items, more=${page.hasMore}, first ${first.toFixed(1)} ms, median ${times[2]!.toFixed(1)} ms, top [${top.join(', ')}]`)
  }
}
store.close()
console.log(peakRss())
