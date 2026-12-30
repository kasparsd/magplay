# magdex

A torrent index that fills itself from the BitTorrent DHT and answers searches in milliseconds. Node 24 or newer, no npm packages. [`magdex-server`](../../apps/magdex/README.md) puts a Torznab API on it.

```ts
import { openMagdex } from 'magdex'

const magdex = await openMagdex({ dataDir: 'data' })
const { items, hasMore } = await magdex.search({ text: 'big buck bunny', categories: [2000], sort: 'seeders', limit: 100, offset: 0 })
await magdex.close()
```

- `openMagdex({ dataDir, cacheMb = 8, crawl = true, packetsPerSecond = 150 })` starts crawling at once. Only one process may have a `dataDir` open.
- `search`, `get`, `status`: categories are Newznab ids, and a multiple of 1000 matches its whole group.
- A search finds words in a torrent's name first, then in the names of its files. `S01` also finds `S01E02` and `1x02`, and `big buck bunny` finds `BigBuckBunny`.
- `contents` says what the file list held: videos, the largest one's size, subtitles, programs. The list itself is not kept.
- `hashV2` is set for torrents that only exist in BitTorrent v2. They need a `btmh` magnet and a client that supports v2.
- `refresh(hashes)` counts seeders again in the background. Call it for results you show whose `checked` is old. On its own, the crawler only counts torrents again that it sees listed and that were last counted over 30 days ago, about 15 a minute.
- `failed` rejects when the index or the crawler stops working. Call `close()` then.
- What the crawler finds is saved together every `saveIntervalS` seconds (60), or once 500 wait. A longer time writes less to the disk; finds can't be searched until then, and a crash loses them. `setSaveInterval(seconds)` changes it while it runs.
- With `titlesEveryDays: 30` it downloads [IMDb's data files](https://developer.imdb.com/non-commercial-datasets/) that often (about 800 MB, never written to disk; for personal, non-commercial use) and finds the film or series of each torrent with [`title-matcher`](../title-matcher/README.md), in the background. `browse`, `titleCounts`, `title` and `latest` then list them, and `status().titles` says how far it is. `setTitles(days)` changes it while it runs; 0 stops it and keeps the titles.
- `importBitmagnet({ dataDir }, stream)` and `importBitmagnetFiles({ dataDir }, stream)` read BitMagnet exports and block while they run.

SQLite runs in a worker thread. The crawler runs on the calling thread and uses a few percent of a core. It opens one connection at a time to each IP address, with a rest of about five seconds before the next, because a seedbox is a peer of many torrents.
