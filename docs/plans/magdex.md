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
- **File names have an index of their own** (decided 2026-12-29), read only when names don't fill the page. It has one entry per file, holding the words of its path, the torrent's name and its category, so all words of a search must be in one file or in that file and the name together. One entry per torrent would be a little smaller but matches words scattered over unrelated tracks: of BitMagnet's extra results in 8 searches, 82 were such noise and 75 were real. It is apart from the name index because names are indexed again whenever their seeder tier changes. Left out: files that add no word to the name, samples, generated names, anything but media, and common words such as "the", whose lists would be most of what a search reads. It adds 0.65 GB to 6.4M torrents ([measured](../checkpoints/2026-12-29-magdex-file-names.md)).
- **File lists are not kept.** Compressed they would take about 900 MB. What is kept of a list are its words and a few facts (videos, largest video, subtitles, programs). Consequence: a change to how files are indexed only reaches torrents found later, or needs the lists from the network again.
- **Names are found by more than their own words:** seasons and episodes in one spelling (`S01E02` is also `s01`, `1x02` is `s01e02`, a range is each of its members), and the parts of joined words. These are made from the stored name, so they can change (see Upgrades).
- **BitTorrent v2:** the DHT knows a v2 torrent by the first 20 bytes of its SHA-256. A hybrid found that way is stored under its v1 hash; a v2-only one keeps its full hash for the magnet. magplay's engine can't play those, so it leaves them out.
- **Read-only DHT node (BEP 43).** It asks and never answers, so it needs no open port, routing table or announce handling, and works behind NAT and a VPN. Hashes come from `sample_infohashes` (BEP 51), names from peers (BEP 9), seeder counts from DHT scrapes (BEP 33).
- **One query finds the peers; many count them** (decided 2026-12-30). Only the node that listed a hash is asked for peers: there are always more hashes than can be fetched, so moving on beats searching. The number of seeders needs the nodes closest to the hash, up to 24 queries, and is only worth it for a torrent that will be saved. The two are never asked in one query, because libtorrent answers a scrape without peers ([measured](../checkpoints/2026-12-30-magdex-crawl-rate.md)).
- **Torrents wait in line for a connection**, at most 200 of them, and when the line is full no more peers are asked for. The first with an address free to contact goes next: each IP address gets one connection at a time and a rest of five seconds, and a torrent whose peers are all in use or resting gives up its connection meanwhile. At most ten peers at one address wait, and at most 100 hashes are taken from one reply, so everything in line gets its turn within about a minute and a node that makes up torrents can't fill it. A torrent is counted before it is saved, so it is written once; when no node answers, it is saved without a count and gets one when a search shows it.
- **Finds are saved once a minute** (decided 2026-12-30), or when 500 wait. Torrents saved together change many of the same pages, so this writes about 37% less than every 5 seconds; five minutes would save only a little more, and a larger write-ahead log hardly anything ([measured](../checkpoints/2026-12-30-magdex-save-interval.md)). It matters for flash storage, not for hard disks. One setting changes it, named after the interval as in Home Assistant and Pi-hole. The cost: finds can't be searched for up to a minute, and a crash loses them.
- **Counts are refreshed when they matter.** Results that were returned to someone and have old counts are scraped again in the background. Refreshes and new torrents take turns to be counted, so neither holds up the other.
- **Torrents that are seen again are counted again** (decided 2026-12-30). A node lists a hash because somebody announced it in the last hours, and about 40% of listed hashes are already indexed. Every 4 seconds, up to 20 of those are looked up and one whose count is over 30 days old is counted, first those without seeders. The listing node only triggers this: alone it saw 279 seeders where full counts of the same 103 torrents saw 7,186. The pace, about 21,600 a day, is set by the disk, because a new count rewrites a row and often a full-text entry. It will not reach everything, and need not: what is still shared is seen most ([measured](../checkpoints/2026-12-30-magdex-stale-counts.md)).
- **Nothing is deleted for being inactive.** Of 80 torrents with 0 seeders in the index, 8 had some when counted again; all 2.2M of them take about 0.7 GB. A torrent that nobody answers for keeps its old count. Ranking such torrents lower needs to know when each was last seen, one byte per torrent for the week, kept apart from the rows because writing a row for each sighting would be several times all other writes. That waits until the figures show it is worth it.
- **Peers without a count** are what nodes that don't know BEP 33 answer. They raise the leechers and leave the seeders as they were.

## Upgrades

`PRAGMA user_version` holds the schema's version. `SCHEMA` in `store.ts` is the baseline; `MIGRATIONS` lists one SQL step per later version. A new database runs all of them, an older one those it lacks, in one transaction before the first search. A released step is never edited. A database from a newer version, or from before the baseline, is refused with a message. While the project has no users, change the baseline and raise `BASELINE` instead of adding a step.

What a step may do depends on what it has to read:

| Change | How |
| --- | --- |
| New column or table | A step. Adding a column takes under 1 ms on 6.4M torrents, because SQLite doesn't rewrite the rows. |
| A new way to index names, or a value that follows from stored columns | A step that creates a `reindex (done, last)` table, and a background job in the worker: a few hundred torrents per transaction, saving its position in the same transaction, resting between batches so that searches go first. Until it is done those torrents are found by the old rules. Tried on 6.4M torrents: about 45 s per million on a Mac without rests. Not in the code until something needs it. |
| A new way to index files | Not possible from what is stored. New torrents get it; older ones keep what they have. If this is wanted often, keep the compressed lists. |
| Removing or changing the type of a column | Avoid: it rewrites the table. Leave the column unused, and tidy up when the baseline moves. |

Nothing is backed up before an upgrade. A failed step rolls back; going back to an older version needs a copy of `index.db` from before.

## Not included

TMDB (posters, descriptions), GraphQL, tags, a web UI, a queue. Films and series for Explore come from IMDb's files instead: see [the decisions](../architecture.md#films-and-series-for-explore).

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
- [x] Run next to BitMagnet on the NAS; BitMagnet was deleted on 2026-12-29
- [ ] Crawl rate on the NAS over days
- [x] CI publishes the image as `ghcr.io/kasparsd/magdex-server`
- [ ] After the first publish: make the package public on GHCR

## Port to TypeScript

- [x] Store, import, crawler, classifier and APIs ported and verified against the Rust version
- [x] Library in `packages/magdex`; the image is built from the repository root
- [x] Measured again on the 6.37M torrents

## File names and upgrades

- [x] Compared layouts on a 1.5M-file sample, and what other indexers store ([research](../research/2026-12-29-torrent-index-data.md))
- [x] File index, season and joined words, contents, v2-only and private torrents
- [x] Import of BitMagnet's file names
- [x] Numbered migrations for later schema changes
- [x] Measured on 6.37M torrents on a Mac
- [x] On the NAS: a new index, both imports, search times ([results](../checkpoints/2026-12-29-explore-from-magdex.md#on-the-nas))
- [ ] Search times there with cold disks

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

## Fill and merge

- [x] `magdex fill` and `magdex merge`: fill an index fast on one computer and add it to another ([decisions](../architecture.md#filling-an-index-on-another-computer), [results](../checkpoints/2026-12-30-magdex-fill-and-merge.md))
- [ ] A fill of several hours, and a merge into the index on the NAS

## Open

- Storing IMDb's titles is slow on a NAS with busy disks and slows searches down while it runs ([measured](../checkpoints/2026-12-29-explore-from-magdex.md#on-the-nas)). Measure the next monthly download there; if it is as slow without BitMagnet, store only the titles that changed.
- Searches sometimes pause for a second or more on the NAS, rarely for ten. Writes and searches share one thread, and small writes swamp its disks; searches were fast once BitMagnet and the title work had stopped.
