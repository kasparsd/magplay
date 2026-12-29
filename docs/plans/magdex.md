# magdex: a small replacement for BitMagnet

## Goal

One headless service that finds torrents on the DHT and answers searches quickly on a NAS. Torznab is the main API; a small read-only REST API serves anything else. There is no bundled UI: a UI is a client of the REST API, like any other program. Status: works in `packages/magdex` and `apps/magdex`, not deployed. Results: [checkpoint](../checkpoints/2026-12-29-magdex-prototype.md). Use: [README](../../apps/magdex/README.md).

## Why

Measured on the NAS on 2026-12-29 (4× Cortex-A72, 6.37M torrents, about 30,000 new a day):

| | BitMagnet 0.10.1 + Postgres |
| --- | --- |
| Memory, 7-day average | 288 MiB + 2,020 MiB (Postgres peak 3,367 MiB) |
| CPU, 7-day average | 0.03 + 0.02 cores: not a problem |
| Disk | 42 GB, of which 28 GB is file lists and 9 GB is `torrent_contents` with its 24 indexes |
| Search `1080p` | 69 s, 30 s when repeated |
| Search `the` | no answer in 90 s |
| Search `ubuntu` | 4.3 s, 0.27 s when repeated |

Broad searches are slow because every match is fetched and sorted by seeders before the first 100 are returned.

## Design

- **One process, one SQLite file.** No Postgres, no job queue. TypeScript on Node without dependencies (decided 2026-12-29, after a Rust prototype proved the design): the gain comes from the index design, and one language keeps it easy to change. `node:sqlite` blocks, so it runs in one worker thread.
- **A package and an app.** `packages/magdex` (`magdex`) is the library: `openMagdex()`, the store, crawler, classifier and import, with no HTTP and no environment variables. `apps/magdex` (`magdex-server`) adds Torznab, REST, settings and the Docker image. Neither imports `@magplay/*`, so they can move to their own repository together.
- **Filters are search tokens.** Each torrent's full-text entry holds its name plus one private-use character for its category and one for its seeder tier (the bit length of the seeder count, 0–12). A search asks for the highest tier first, newest first, and stops when it has enough. A broad search therefore reads a few hundred rows whatever the size of the index. The order within a page is by seeders; between pages it is exact to a factor of two.
- **Rare searches are exact.** A plain query limited to 500 matches runs first. When it returns everything there is, those rows are sorted by seeders and no tiers are used.
- **The full-text index stores no text** (`content=''`, `contentless_delete=1`, `detail=none`): it answers "which rows contain all these words", which is all that is asked of it.
- **No file lists.** They are read once, to classify a new torrent, and dropped. Only the file count is kept. Consequence: a search doesn't match file names inside a torrent, which loses up to half of BitMagnet's results for some searches.
- **Read-only DHT node (BEP 43).** It asks and never answers, so it needs no open port, routing table or announce handling, and works behind NAT and a VPN. Hashes come from `sample_infohashes` (BEP 51), names from peers (BEP 9), seeder counts from DHT scrapes (BEP 33).
- **Counts are refreshed on demand.** Results that were returned to someone and have old counts are scraped again in the background; the rest of the index is left alone. Refreshes have their own few lookups, so they can't hold up discovery.

## Not included

TMDB matching (titles, posters, genres, ratings), GraphQL, tags, a web UI, file lists, a queue. madplay's Explore page uses BitMagnet's GraphQL for titles and genres, so it keeps needing BitMagnet until that is decided (see Open).

## API

- `GET /torznab/api?t=caps|search|tvsearch|movie|music|book`, the same address as BitMagnet, so `TORZNAB_URL` only changes host. `q`, `cat` (comma separated), `limit` (max 100), `offset`; `season` and `ep` on `tvsearch` add `S01E02` to the search. An empty `q` returns the newest.
- `GET /api/torrents?q=&cat=&sort=seeders|added&limit=&offset=` → `{ items, hasMore }`; `GET /api/torrents/{infoHash}`.
- `GET /api/status` → index and crawler counters. `GET /health`.

The REST API is read-only and sends `Access-Control-Allow-Origin: *`, so a UI can be hosted anywhere.

## Progress

- [x] Measure BitMagnet
- [x] Prove the index design on the real 6.37M torrents
- [x] Store and import
- [x] Crawler
- [x] Torznab and REST
- [x] Docker image, benchmark on a Mac, docs
- [ ] Run next to BitMagnet on the NAS: search times with a cold cache, crawl rate over days
- [x] CI publishes the image as `ghcr.io/kasparsd/magdex-server`
- [ ] After the first publish: make the package public on GHCR

## Port to TypeScript

- [x] Store, import, crawler, classifier and APIs ported and verified against the Rust version
- [x] Library in `packages/magdex`; the image is built from the repository root
- [x] Measured again on the 6.37M torrents

## Inside magplay

Decided 2026-12-29: magplay can run magdex in its own process as one more search source, **off by default**, after the port has been measured. On a NAS a separate container stays the better choice, because a crawler problem can then not interrupt playback and other programs can use the index.

- [x] `MAGDEX_ENABLED` (default `false`) and the same switch in Settings; the variable wins, as for other settings. `compose.yml` sets it to `true`. `mikrotik.yml` leaves it unset: running out of memory there can take the network down, and the variable would make the switch in Settings read-only. Reconsider after a few days on an RB5009 (memory, connection count, streaming while it crawls)
- [x] With no search sources set up, magplay offers to turn it on
- [x] It stops while the disk has less than `MIN_FREE_GB` free, since RouterOS apps cannot require a disk size
- [x] Memory profiled inside magplay (heap, buffers, worker thread, SQLite cache) and reduced where it doesn't slow the crawl or searches
- [x] Memory measured in the core image with the 384 MiB limit the MikroTik guide uses, streaming while it crawls
- [x] While off, its code is not even loaded (dynamic import), so small devices pay no memory for it
- [x] Its folder under `CACHE_DIR`, outside the cache limit's eviction
- [x] A source adapter that calls the library directly
- [x] Status menu and debug page show it; it starts and stops with the setting, and shuts down cleanly
- [x] Playback doesn't suffer while it crawls: on a Mac, event-loop delay p99 8.9 ms against 6.8, and at most 104 ms. Not tested on slower hardware

## Open

- File names: index the words of a torrent's largest few files as well, if the lost results matter. The crawler already sees them; existing torrents would need them from BitMagnet's `torrent_files`.
- Explore: drop it without BitMagnet, or browse by parsed title, year and resolution without TMDB, or add optional TMDB lookups.
- Running it on the NAS, and when to stop BitMagnet.
