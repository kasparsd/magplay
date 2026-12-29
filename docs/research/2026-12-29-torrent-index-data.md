# What a torrent index could capture, index and look up (for magdex)

Date: 2026-12-29. Planning input, not canonical. Sources are public files read on this date from each project's default branch (they can differ from released versions, including the BitMagnet 0.10.1 in use). Claims marked **(inference)** are my reasoning, **(estimate)** are my numbers, **(unverified)** could not be checked. Sizes credited to "lead" were measured before this report and not re-measured.

## Summary

magdex's gap is not the engine but what reaches the index. BitMagnet also indexes [file paths and TMDB titles](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/model/torrent_contents.go); magdex indexes only the name. The information that cannot be recovered later without fetching metadata from the swarm again is the file list, so decide what to distil from it at crawl time. Most other "metadata" (year, episode, resolution, codec, group, language) is already in the stored name and can be derived on read or re-indexed later. magplay reads only title, info hash, magnet, size and seeders from Torznab ([torznab.ts](../../packages/indexers/src/torznab.ts)), so extra Torznab attributes give it nothing today.

One design constraint shapes everything: the FTS table is contentless, and a seeder-tier change deletes and re-inserts the document from the stored name ([store.ts](../../packages/magdex/src/store.ts), `updateCounts`). Anything else added to that document must be stored too, or it is lost on the first tier change.

| Rank | Data or change | Verdict | Why | Cost per torrent |
| --- | --- | --- | --- | --- |
| 1 | Words from file names that the name lacks (largest and playable files, capped), stored in a side table and added to the FTS document | **Capture now** | Recall; cannot be backfilled from the DHT cheaply | about 43–65 B averaged over all torrents for the word index (lead's 275–411 MB for up to 50 files, divided by 6.37M), plus the stored word string (estimate 20–100 B, unmeasured) |
| 2 | Synthetic season/episode tokens (`S01E02` also matches `s01`; `1x02` matches `s01e02`), parsed from name and file paths | **Capture now** | Recall for `tvsearch`, which today [appends `S01E02` or `S01`](../../apps/magdex/src/http.ts) as a word | a few bytes (estimate) |
| 3 | v2-only torrents (BEP 52) | **Capture now** (fix) | magdex silently drops them | same as a v1 torrent |
| 4 | `private` flag: do not store private torrents | **Capture now** | Such a torrent should not be fetched or shared this way ([BEP 27](https://www.bittorrent.org/beps/bep_0027.html)) | 0 |
| 5 | Facts from the file list: video count, largest video's size and extension, has subtitles, has executable | **Capture now** | Spam flag, "playable" filter, season packs; lost once the list is dropped | 4–8 B (estimate) |
| 6 | Year, resolution, codec, HDR, audio, source, group, language from the name | **Derive on read** | The name is stored; [release-info](../../packages/release-info/src/index.ts) already does most of it | 0 |
| 7 | Compressed file list in a side table | **Optional** (on for a NAS, off for a router) | Detail page, reclassifying, re-indexing without the swarm | 224 B per multi-file torrent (lead) |
| 8 | Title aliases looked up lazily (query side), from TMDB or IMDb datasets | **Optional** | Finds releases under another title; *arr already sends alternative titles | 0 per torrent, a small cache |
| 9 | Retention: drop long-dead, never-seeded torrents | **Optional**, but plan for it | About 11M new a year at the NAS's measured 30,000 a day | saves |
| 10 | CJK-aware indexing (split or bigram CJK characters) | **Optional** | `unicode61` keeps a CJK run as one token | only CJK names grow |
| 11 | Exact total size plus largest-file size as a duplicate hint; v2 `pieces root` | **Optional / later** | Deduplicating near-identical releases | 0–32 B per file |
| – | Piece hashes, peer IPs, per-torrent TMDB matching at index time, TVDB, MusicBrainz, OpenLibrary, BEP 46, tracker lists, scrape history | **Skip** | Size, privacy, licence or no consumer | – |

For scale: 1.14 GB / 6.37M torrents (lead) is about 179 B per torrent; at 30,000 a day every extra 100 B is about 1.1 GB a year (estimate).

## Projects

| Project | Engine | What is searched | File lists | Swarm counts | Cleanup |
| --- | --- | --- | --- | --- | --- |
| BitMagnet | Postgres `tsvector` | hash, name, file paths, content title and attributes | one row per file, first 100 by default | DHT scrape, refreshed after 30 days if seen again | classifier deletes only |
| magnetico (original, archived) | SQLite FTS5 or Postgres | name (SQLite) | one row per file | columns exist, I saw no writer | none seen |
| magnetico (tgragnato fork) | SQLite FTS5 or Postgres `pg_trgm` | name (SQLite); name and paths (Postgres) | one row per file | I saw no writer | none seen |
| BitTrawler | SQLite FTS5, one file per month | name plus season, episode and pack tokens | only the largest file's path and a count | stored at insert | drops months older than 12 |
| DHTSearch | own on-disk inverted index | name, file names, extensions | up to 5,000 per torrent | repeated connect-and-count, 6 h to 3 days | removes after 60 days without life |
| btdig / dhtcrawler2 | MongoDB text search or Sphinx (the open-source crawler) | (unverified) | names and file lists (per Wikipedia) | none found | unknown |
| gDHT | Elasticsearch, Redis queue | (unverified) | (unverified) | unknown | filters unwanted |
| Torrentinim | SQLite FTS5 (porter) | name | none | scraped from websites | none |

### BitMagnet

- Schema: `torrents`, `torrent_files(info_hash, index, path, extension, size)`, `torrents_torrent_sources(seeders, leechers, …)`, `content` and `torrent_contents` with many B-tree indexes plus GIN and trigram indexes ([00001_init.sql](https://github.com/bitmagnet-io/bitmagnet/blob/main/migrations/00001_init.sql)). Later migrations moved `tsv` to a column written by the application ([00006](https://github.com/bitmagnet-io/bitmagnet/blob/main/migrations/00006_tsv.sql)), split piece hashes into `torrent_pieces` ([00013](https://github.com/bitmagnet-io/bitmagnet/blob/main/migrations/00013_torrent_pieces.sql)), and dropped the stored scrape bloom filters "to save space" ([00017](https://github.com/bitmagnet-io/bitmagnet/blob/main/migrations/00017_ordering_fields.sql)).
- Defaults: `SaveFilesThreshold` 100, `SavePieces` false, `RescrapeThreshold` 30 days ([config.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/dhtcrawler/config.go)). Files past the threshold are discarded and the torrent marked `over_threshold` ([persist.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/dhtcrawler/persist.go)). Rescrape happens only when the crawler meets a known hash whose counts are old ([infohash_triage.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/dhtcrawler/infohash_triage.go)).
- The search vector weighs hash and name highest (A), then content, then video attributes and release group (C), then file paths (D) ([torrent_contents.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/model/torrent_contents.go)). Content adds title, original title, year, genres and external ids ([content.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/model/content.go)). Shared path prefixes and suffixes are cut before indexing ([torrents.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/model/torrents.go), `fileSearchStrings`).
- The tokenizer lowercases, transliterates non-ASCII to ASCII and breaks each character above U+1FFF into its own token ([tokenizer.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/database/fts/tokenizer.go)). This is a likely source of matches magdex misses for non-Latin names **(inference)**.
- A Torznab query with text is ordered by relevance, not seeders, unless the profile disables it ([search_options.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/torznab/adapter/search_options.go)).
- Classification first searches local `content`, then TMDB, and deletes banned torrents and optionally adult ones ([classifier.core.yml](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/classifier/classifier.core.yml), [search.go](https://github.com/bitmagnet-io/bitmagnet/blob/main/internal/classifier/search.go)).
- Users have asked for disk limits ([#495](https://github.com/bitmagnet-io/bitmagnet/issues/495), [#187](https://github.com/bitmagnet-io/bitmagnet/issues/187)).

### magnetico and its forks

The [original](https://github.com/boramalper/magnetico/blob/master/pkg/persistence/sqlite3.go) (archived, last push 2022) stores `torrents` and `files(torrent_id, size, path)`, with an FTS5 index over the name only (porter plus punctuation separators), ranked by bm25. The maintained [tgragnato fork](https://github.com/tgragnato/magnetico/blob/main/persistence/sqlite3.go) keeps that for SQLite; its [Postgres backend](https://github.com/tgragnato/magnetico/blob/main/persistence/postgres.go) uses `ILIKE` over name and file paths with `pg_trgm` indexes, with `files` partitioned by 100. It can also [feed BitMagnet's import API](https://github.com/tgragnato/magnetico/blob/main/README.md).

### BitTrawler

The closest relative: a [rewrite of BitMagnet on SQLite](https://github.com/BitTrawler/bittrawler/blob/main/README.md). Its [schema](https://github.com/BitTrawler/bittrawler/blob/main/internal/store/migrations/0001_init.sql) is one `torrents` table (with `primary_file`, `files_count`, `seasons`, `episodes`, `air_date`) and an external-content FTS5 table over `name, seasons, episodes, kind`. Seasons and episodes are [synthetic tokens](https://github.com/BitTrawler/bittrawler/blob/main/internal/store/row.go), so packs and episodes can be told apart. The last query word is a [prefix match](https://github.com/BitTrawler/bittrawler/blob/main/internal/store/search.go). The classifier lets [the file list overrule the name](https://github.com/BitTrawler/bittrawler/blob/main/internal/classify/rules.go) ("a name that says 1080p is no defence against a file list of executables"). Its README claims about 292 B per torrent against 65 GB+ per 10M for BitMagnet (their number, not verified). It does not index inner file names.

### DHTSearch

A [Python project](https://github.com/0xenca/DHTSearch/blob/main/README.md) (very new, no stars) worth reading for design. It indexes [every file name](https://github.com/0xenca/DHTSearch/blob/main/store.py) (up to 5,000 per torrent) into a [log-structured inverted index](https://github.com/0xenca/DHTSearch/blob/main/segindex.py): immutable segments, no in-place writes. The author says SQLite had cost "~2 MB per indexed torrent" in writes (their claim, their setup). It keeps a 160-byte tombstone for removed torrents and counts only peers it could connect to, showing BEP 33 and tracker numbers separately. That probing costs thousands of connections and does not fit magdex's limits **(inference)**.

### Others

- [btdig](https://en.wikipedia.org/wiki/BTDigg) searches names and file lists; the current service's internals are not public. The open [dhtcrawler2](https://github.com/btdig/dhtcrawler2) used MongoDB text search, or Sphinx through a separate builder.
- [gDHT](https://github.com/Olament/gDHT): crawler, Redis queue, Elasticsearch (inactive since 2023).
- [Torrentinim](https://github.com/sergiotapia/torrentinim/blob/master/src/database.nim) is not a DHT crawler; it scrapes websites into one table and FTS5 over the name.
- [Spotweb](https://github.com/spotweb/spotweb) is a Usenet posting system, not relevant.
- Libraries and research crawlers: [mldht](https://github.com/the8472/mldht) has an indexing mode that dumps torrents. [Wolchok and Halderman (WOOT 2010)](https://www.usenix.org/legacy/event/woot10/tech/full_papers/Wolchok.pdf) built a prototype that indexed the concatenated file names and description in PostgreSQL full-text search and ranked by DHT peer count.

### Jackett and Prowlarr

They normalise, they do not index. Fields in Jackett's [ReleaseInfo](https://github.com/Jackett/Jackett/blob/master/src/Jackett.Common/Models/ReleaseInfo.cs) and Prowlarr's [ReleaseInfo](https://github.com/Prowlarr/Prowlarr/blob/develop/src/NzbDrone.Core/Parser/Model/ReleaseInfo.cs) / [TorrentInfo](https://github.com/Prowlarr/Prowlarr/blob/develop/src/NzbDrone.Core/Parser/Model/TorrentInfo.cs): title, guid, links, publish date, categories, size, files, grabs, seeders, peers, info hash, magnet, external ids (IMDb, TMDb, TVDB, TVMaze, Trakt, Douban, TvRage), year, genres, languages, subtitles, book and music fields, poster, ratio and freeleech factors. Most of these exist for private trackers that publish them.

## Data a DHT crawler can get

### Info dictionary, through ut_metadata

[BEP 9](https://www.bittorrent.org/beps/bep_0009.html) transfers only the info dictionary. One fetch gets all of it, so storing more has no network cost.

| Field | Spec | Use for magdex |
| --- | --- | --- |
| `name`, `files[].path`, `length` | [BEP 3](https://www.bittorrent.org/beps/bep_0003.html) | already read; paths dropped |
| `piece length`, `pieces` | BEP 3 | piece length is cheap but of little use; `pieces` is 20 B per piece, skip |
| `private` | [BEP 27](https://www.bittorrent.org/beps/bep_0027.html) | drop such torrents |
| `attr` (`p` padding, `x` executable, `h` hidden, `l` symlink), per-file `sha1` | [BEP 47](https://www.bittorrent.org/beps/bep_0047.html) | padding already skipped; `x` is a spam hint; `sha1` is optional and only a hint |
| `meta version`, `file tree`, `pieces root` | [BEP 52](https://www.bittorrent.org/beps/bep_0052.html) | v2 file lists; `pieces root` (32 B) identifies identical files across torrents |
| `similar`, `collections` | [BEP 38](https://www.bittorrent.org/beps/bep_0038.html) | may be inside or outside info; how often they occur is unknown; skip |
| `source` | de facto convention of private trackers **(unverified, I found no BEP)** | skip |
| `name.utf-8`, `path.utf-8` | de facto convention (BEP 3 already requires UTF-8) | already preferred |

**Gap found:** [`parseInfo`](../../packages/magdex/src/metadata.ts) returns nothing for a v2-only torrent (no `files`, no `length`), and `exchange` accepts metadata only when its SHA-1 equals the requested hash, while v2 identifies a torrent by SHA-256, truncated to 20 bytes on the DHT ([BEP 52](https://www.bittorrent.org/beps/bep_0052.html)). Hybrid torrents found by their v1 hash work. How common v2-only torrents are is unknown.

Non-UTF-8 names are decoded lossily today. The `encoding` key that would help normally sits outside the info dictionary **(unverified convention)**.

### Not available through ut_metadata

Tracker URLs (`announce`, `announce-list`), `comment`, `creation date`, `created by`, v2 `piece layers`, and anything a website shows (description, uploader, category, grabs). They live outside the info dictionary or only on sites ([BEP 9](https://www.bittorrent.org/beps/bep_0009.html), [BEP 52](https://www.bittorrent.org/beps/bep_0052.html)). "Publish date" in magdex can only mean "first seen".

### Swarm and discovery

| Source | Gives | Cost and limits |
| --- | --- | --- |
| [BEP 5](https://www.bittorrent.org/beps/bep_0005.html) `get_peers` | peers (IP and port) | one lookup per torrent; do not store IPs |
| [BEP 33](https://www.bittorrent.org/beps/bep_0033.html) scrape | two 256-byte bloom filters, estimates of seeds and peers | free with `get_peers` when nodes support it; accuracy breaks down toward 6,000–8,000 peers |
| [BEP 51](https://www.bittorrent.org/beps/bep_0051.html) `sample_infohashes` | hashes only, no names; node's `interval` up to 6 h | what magdex uses |
| [BEP 15](https://www.bittorrent.org/beps/bep_0015.html) / [BEP 48](https://www.bittorrent.org/beps/bep_0048.html) tracker scrape | seeders, leechers, completed downloads; about 74 hashes per UDP request | needs a chosen list of public trackers (none come with the metadata); tells them what you index |
| [BEP 46](https://www.bittorrent.org/beps/bep_0046.html) mutable torrents | the current hash behind a public key | you must already know the key; a BEP 43 read-only node cannot collect them; skip |

Batched tracker scrape is the cheapest way to refresh many counts and to check for dead torrents before deleting them **(inference)**.

## Derived data (local, no service)

| Derived | From | Where |
| --- | --- | --- |
| Title, year, season, episode, resolution, codec, HDR, audio, source, group, language | name, sometimes file paths | on read; only season/episode needs index tokens |
| Playable file count, largest video, containers, subtitles, sample/extras | file list | at crawl time ([`listFiles`](../../packages/release-info/src/index.ts) has the rules) |
| Spam or fake | video-like name with only executables or archives; `PROGRAM_EXT`; tiny "movie" | at crawl time; magplay already warns on programs |
| Duplicates | same size and same file sizes; identical `pieces root` sets | optional; [cross-seed](https://www.cross-seed.org/docs/basics/faq-troubleshooting) matches on file names and sizes, with mismatches when trees differ. Matching sizes are a hint, not proof |

### Torznab attributes and who reads them

The [Torznab 1.3 draft](https://torznab.github.io/spec-1.3-draft/torznab/Specification-v1.3.html) defines, among others: `size`, `category`, `files`, `seeders`, `leechers`, `peers`, `infohash`, `magneturl`, `grabs`, `year`, `team`, `season`, `episode`, `video`, `resolution`, `audio`, `language`, `subs`, `genre`, `tvdbid`, `tmdbid`, `imdb`, `tag`, volume factors.

| Client | Torznab attributes its parser reads |
| --- | --- |
| [Sonarr](https://github.com/Sonarr/Sonarr/blob/develop/src/NzbDrone.Core/Indexers/Torznab/TorznabRssParser.cs) | size, seeders, leechers, peers, infohash, magneturl, language, tvdbid, rageid, imdb, tag, volume factors |
| [Radarr](https://github.com/Radarr/Radarr/blob/develop/src/NzbDrone.Core/Indexers/Torznab/TorznabRssParser.cs) | size, seeders, leechers, peers, infohash, magneturl, language, tmdbid, imdb, tag, volume factors |
| [Prowlarr](https://github.com/Prowlarr/Prowlarr/blob/develop/src/NzbDrone.Core/Indexers/Definitions/Torznab/TorznabRssParser.cs) | size, seeders, leechers, peers, infohash, magneturl, imdbid, coverurl, volume factors, plus what its base class reads |
| magplay | title, infohash, magneturl, size, seeders |

None of these torrent parsers reads `season`, `episode`, `resolution`, `video` or `year`; Sonarr and Radarr take quality and episode from the title. magdex already emits everything useful except `language` (and ids, which need external matching). *arr searches by id only when an indexer advertises it, and otherwise sends text for each known title and alternative title ([Radarr](https://github.com/Radarr/Radarr/blob/develop/src/NzbDrone.Core/Indexers/Newznab/NewznabRequestGenerator.cs), [Sonarr](https://github.com/Sonarr/Sonarr/blob/develop/src/NzbDrone.Core/Indexers/Newznab/NewznabRequestGenerator.cs)).

## External lookups

| Source | Adds | Licence and limits | Offline size |
| --- | --- | --- | --- |
| TMDB | ids, original and alternative titles, genres, posters, ratings | free for non-commercial use with attribution ([FAQ](https://developer.themoviedb.org/docs/faq)); no cache older than 6 months, no redistribution without agreement ([terms](https://www.themoviedb.org/api-terms-of-use)); about 40 requests a second ([limits](https://developer.themoviedb.org/docs/rate-limiting)); each user needs a key | not offered as a full dataset (unverified) |
| [IMDb datasets](https://data.imdb.com/non-commercial-datasets/) | titles, `akas` by region, year, episodes, genres, ratings | personal and non-commercial only; refreshed daily | gzipped on 2026-12-29 (HTTP headers of datasets.imdbws.com): akas 530 MB, basics 233 MB, episode 56 MB, ratings 9 MB |
| [Wikidata](https://www.wikidata.org/wiki/Wikidata:Data_access) | labels and aliases in many languages, cross ids | CC0; avoid bulk use of the query service | full dumps are very large (size not checked) |
| [TheTVDB](https://thetvdb.com/api-information) | TV ids and titles | negotiated licence, attribution with link | none |
| [MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting) | artist and album names | about 1 request a second per IP; core data CC0, the rest CC BY-NC-SA ([licence](https://musicbrainz.org/doc/About/Data_License)) | not checked |
| [Open Library](https://openlibrary.org/developers/api) | book titles and authors | 1–3 requests a second; no bulk use of the API | monthly dumps, all types about 12 GB compressed ([dumps](https://openlibrary.org/developers/dumps)) |

**Lazy beats eager (inference).** To find releases, expand the query, not the index: resolve the typed title to its aliases once, cache them, and run one FTS match per alias. It costs nothing per torrent, works on old rows, and needs no matching of millions of names. The price is one or a few extra index probes per search and a network call on first use. Posters and genres for results on screen can be fetched the same way from the parsed title and year, within TMDB's 6-month cache rule. Browsing *by* genre is the one thing that needs eager matching; only 15% of torrents in the NAS's BitMagnet are linked to TMDB (lead). The IMDb files are too large to be a default on a router.

## Per candidate: value and cost

Value: ● high, ◐ some, – none. "Rewrite" means a seeder update forces it to be written again.

| Candidate | Recall | Rank / filter | Player and *arr | Bytes per torrent | Rewrite on seeder update | Extra disk reads per search | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| File-name words | ● | – | ● | see summary | only on a tier change: FTS re-insert needs the stored words | no extra seeks; longer doclists for common words (inference) | more noise matches; ranking by seeders does not demote them |
| Season/episode tokens | ● | ◐ | ● | few (estimate) | re-derived from stored text on tier change | none | |
| File facts (flags, largest video) | – | ● | ● | 4–8 (estimate) | no, if outside the counts path | none when in the row | |
| Compressed file list | – | – | ◐ | 224 per multi-file (lead) | keep in a side table | none; one seek on detail view | may contain personal file names |
| Parsed quality attributes | – | ◐ | ◐ | 0 derived | – | none | filtering server-side would need tokens |
| Title aliases (query side) | ◐ | – | ◐ | 0 | – | one per alias | licence, key, network |
| External ids per torrent | ◐ | ◐ | ◐ | about 8 (estimate) plus a shared content table | no | one per result | needs matching accuracy work |
| `pieces root` | – | ◐ | – | 32 per file | no | none | v2 and hybrid only |
| Retention | – | ◐ (less dead noise) | ◐ | negative | – | fewer | `Store.#count` assumes rows are never deleted |

**Where to put file words (inference).** Keeping them in the existing FTS document is the simple option: one MATCH, same category and tier filters. It needs the word string stored in a side table (not in the `torrents` row, so count updates do not rewrite it) and read when the tier changes. A second FTS table without filter tokens avoids re-inserts but then category and tier filtering needs a join, which loses the doclist-only trick. If the compressed list is stored anyway, the words can be rebuilt from it instead of stored twice.

Existing rows cannot get file words from magdex itself without refetching metadata. A one-off BitMagnet export of `torrent_files` can fill them, limited to the first 100 files per torrent by default.

## Privacy, legal and abuse

- The banned-word filter already runs over name and paths ([classify.ts](../../packages/magdex/src/classify.ts)); indexing file words does not widen what is stored past it, but storing lists keeps more text about each torrent.
- File lists can expose names, e-mail addresses or folder paths from carelessly made torrents. Keep them out of the public REST list responses **(inference)**.
- Never store peer IP addresses. A crawler's own IP is visible to the DHT and to any tracker it scrapes; BitTrawler recommends a VPN.
- Private torrents found on the DHT are leaks; drop them.
- TMDB and IMDb terms restrict redistribution, so do not serve their data to third parties from the REST API without checking the terms.

## Open questions

1. How much recall do file words recover? Measure on the NAS export: the BitMagnet-only results for the test queries, split into file-name matches, TMDB-title matches and tokenizer differences (the lead is checking this).
2. How should file words be capped: files, words or bytes per torrent? What is the stored size of the word strings? Neither is measured.
3. What share of DHT torrents is v2-only, private, or has non-UTF-8 names? Counters in the crawler would answer this within hours.
4. How often do seeder tiers change in practice, and what does a re-insert with a long document cost on a spinning disk?
5. Is the full list worth 224 B per multi-file torrent on the NAS? It is about the size of today's whole record.
6. What retention rule is acceptable, given that a dead torrent can revive?
7. Does a Sonarr season search find magdex's episode releases today? By tokenisation `S01` should not match `S01E02` ([FTS5 unicode61](https://sqlite.org/fts5.html#unicode61_tokenizer)); not tested against Sonarr.
