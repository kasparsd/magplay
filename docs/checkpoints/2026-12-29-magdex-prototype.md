# magdex against BitMagnet

Data: all 6,374,903 torrents exported from the NAS's BitMagnet 0.10.1. magdex ran on an Apple Silicon Mac with a warm file cache; BitMagnet ran on the NAS (4× Cortex-A72). **Search times are therefore not a like-for-like comparison**; disk size is. magdex has not run on the NAS. A Rust prototype came first and proved the design; the TypeScript port replaced it the same day and is measured the same way.

| | BitMagnet + Postgres (NAS) | magdex, TypeScript (Mac) | Rust prototype (Mac) |
| --- | --- | --- | --- |
| Disk | 42 GB | 1.14 GB | 1.14 GB |
| Memory, searching and crawling | 2.3 GB, 7-day average | 66–102 MB, 3-minute run | 22 MB, 3-minute run |
| CPU | 0.04 cores, 7-day average | about 0.05 cores | about 0.03 cores |
| New torrents | about 21 a minute (30,000 a day) | 59 in 3 minutes | 62 in 3 minutes |
| Search `1080p` | 69 s | 19 ms, 5 ms repeated | 4 ms |
| Search `the` | no answer in 90 s | 24 ms, 8 ms repeated | 14 ms |
| Search `ubuntu` | 4.3 s, 0.27 s repeated | 33 ms, 8 ms repeated | 28 ms |
| Slowest search tried | over 90 s | 129 ms (`the 1080p x265 2024`) | 99 ms |
| Import | – | 228 s, 124 MB peak, beside a running crawl | 219 s, 23 MB peak |

Node ran with the image's flags (`--max-semi-space-size=1 --max-old-space-size=96`); without them an import peaked at 226 MB. The crawl rate was measured while the import ran on the same machine.

The classifier gives the same category as the Rust one for all of 106,248 real names. The Rust and TypeScript versions read each other's database files.

## What magdex doesn't find

It returned 21 of BitMagnet's 40 results for `big buck bunny`, 48 of 77 for `night of the living dead 1968`, 22 of 24 for `sintel 2010` and 1 of 8 for `S01E02 1080p nasa`. None of the missing ones has every word in its name: BitMagnet also matches file names and TMDB titles. Where both returned a full page (`ubuntu`), magdex's best-seeded result had over 230 seeders and BitMagnet's 18, because BitMagnet's Torznab page is not the best-seeded matches.

## Memory inside magplay

The core image in a 384 MiB container on linux/arm64, with the compile cache, on the 6.37M-torrent index. With the index on, it crawled the live DHT and answered a search every second throughout. Anonymous memory, one run each; peaks moved by up to 35 MiB between runs.

| Phase, peak | Index off | Index on |
| --- | --- | --- |
| Idle | 39 MiB | 58 MiB |
| Streaming from a peer | 72 MiB | 111 MiB |
| Streaming from the cache | 102 MiB | 91 MiB |
| Node remux of 60 s | 163 MiB | 196 MiB |
| At rest after a collection | 40 MiB | 75 MiB |

Searches took 26 ms on average and 219 ms at most. A search within the first seconds of a start fails with "still starting" when the index is the only source.

- **SQLite cache 16 → 8 MB:** about 5 MiB less, with the same search times on a warm file cache.
- **Tried hashes kept as 32-bit numbers:** 8–10 MiB less once 100,000 are held, after some hours. At most one new hash in 40,000 is skipped by mistake.
- **Metadata limited to 2 MB, from 8:** 60 connections can receive at once, so this bounds the worst case. Torrents with more are not indexed.
- **[Compile cache](../resources.md#container-memory) in the image:** about 13 MiB less with the index on. The store was briefly plain JavaScript for part of the same saving.

The standalone server used 25 MiB with crawling off, down from 43. The table at the top was measured before these changes.

## Found on the way

- Refreshing the seeder counts of search results took every lookup slot, and discovery stood still for over a minute after a few searches. Refreshes now have a quarter as many lookups of their own.
- `node:sqlite` reads the last insert rowid after every write, and FTS5 writes rows whose ids don't fit in a JavaScript number, so writes failed after a few count updates. Write statements read integers as bigints.
- A torrent listing 350,000 files blocked the main thread for 0.7 s. Torrents with more than 20,000 files are skipped.

Each has a regression test.

## Not checked

A router. The NAS itself, including a cold cache on its spinning disks; runs longer than three minutes; Sonarr, Radarr and Prowlarr; how BEP 33 seeder estimates compare with BitMagnet's.
