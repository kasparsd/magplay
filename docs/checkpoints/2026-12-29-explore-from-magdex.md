# Explore from the built-in index

All 6,381,770 torrents from the NAS's BitMagnet on an Apple Silicon Mac, with IMDb's real files of the same day served locally. The NAS has [its own section](#on-the-nas).

| | |
| --- | --- |
| Titles kept, of 13.1 million | 423,905, with 1.5 million other names |
| Reading the three files | 17 s |
| Fetching and storing them in the index, with searches going on | 70 s |
| First matching of all torrents, in the background at half speed | about 20 min (estimated from the first half) |
| First matching at full speed | 5 min 34 s |
| Searches meanwhile | median 4 ms, slowest 50 ms |
| Index size | 1.97 → 2.08 GB |

**Against BitMagnet's matches** (every seventh torrent, 911,681): 126,682 the same, 3,683 to another title, 5,895 only in BitMagnet (2,306 of them titles without an IMDb id or with too few votes) and 76,277 only in magdex. Of 45 of those last ones read by hand, about 41 were right. Those were read before a limit that dropped names with over 60 candidates was removed; with it, magdex missed 13% of BitMagnet's matches. Where the two differ, magdex was mostly right (the British Taskmaster, Justice League, Suits), but `Start-Up` (Korean) became StartUp.

**Explore over HTTP:** a page of titles 6 to 18 ms, film counts 83 ms, series counts 26 ms, The Matrix with its 279 releases 6 ms.

**Model:** 91.7% found and 99.9% correct on 1,854 releases with a known IMDb id, against 81.9% and 99.2% for BitMagnet. [Below](#picking-a-match-rules-or-a-small-model) are the other variants.

Checks: 550 unit tests, the peer tests, 131 browser tests, types and lint passed.

## On the NAS

Later the same evening, on the owner's QNAP: 4× Cortex-A72, 16 GB, three 6 TB disks in RAID 5 with an SSD cache, about 20 other containers. BitMagnet was then deleted. All times are over the home network, one search at a time.

| | Same ten searches, median | Searches not run before, median |
| --- | --- | --- |
| Storing titles, BitMagnet running | 8.9 s | 29 s (one) |
| Storing titles, BitMagnet stopped | 3.3 s | 12.4 s (three, one timed out at 30 s) |
| Titles done, BitMagnet stopped, index just copied there | 0.11 s | 0.05 s (five) |
| After a restart | 0.06 s | 0.38 s (five) |
| After the next restart | 0.06 s | 0.19 s (five) |

Explore's pages took 0.05 to 0.2 s after the restarts, and film counts about 1 s.

- **Storing titles was too slow there to finish.** It takes 70 seconds on the Mac; on the NAS it had not finished after 24 minutes, while searches slowed down or timed out. BitMagnet was running for the first part. The index was copied to the Mac, given its titles and matched there (62 s and 8 min), and copied back: 1,449,602 of 6,384,685 torrents have a title.
- **Small writes swamp the disks.** One of the three is a WD60EFAX, which records in overlapping tracks (SMR). It took about 900 ms per read while the others took about 100. With the writes gone it took 30 to 120 ms.
- **A restart doesn't empty the system's file cache**, so none of this is a search with cold disks.
- Not tested: the monthly download on the NAS without BitMagnet, and playback.

## Picking a match: rules or a small model

BitMagnet's matches are plentiful but were made by rules, so agreement with them isn't accuracy. The test list is 1,854 torrents that state one IMDb id in their name or files; no training uses them, and the id is hidden from the model.

| | Found | Correct when matched |
| --- | --- | --- |
| BitMagnet | 81.9% | 99.2% |
| Title before the year or first mark | 81.8% | 99.3% |
| Rules over all candidates | 87.2% | 99.1% |
| Small network, TMDB's titles | 86.1% | 99.4% |
| Small network, IMDb's titles and translated names | 91.7% | 99.9% |

With the right title hidden, it picks another for 4.0% of releases. Of music, software and books, it takes 0.9% for a film.

IMDb lists 13 million titles. Those with 25 votes (10 when from this year or last, 100 for shorts) are 424,000 and hold nearly every torrent BitMagnet matched.

### Without TMDB's or IMDb's data

A side experiment on 2026-12-29 asked whether a title list and a model could be distributed freely. It trained the same network on generated names: real release layouts with Wikidata's titles put in. Found / correct at the same threshold; the last two columns take BitMagnet's matches as the truth, so they are approximate.

| Titles | Weights | Known IMDb id | Ordinary releases | From 2025 on | Not a film, but matched |
| --- | --- | --- | --- | --- | --- |
| IMDb | current | 91.7 / 99.9 | 96.7 / 99.0 | 95.7 / 98.5 | 1.0% |
| IMDb | from Wikidata | 93.4 / 99.5 | 96.3 / 98.7 | 95.8 / 98.0 | 2.6% |
| Wikidata | from Wikidata | 89.5 / 99.2 | 89.1 / 97.2 | 82.6 / 96.2 | 1.8% |

**Decision (owner): IMDb's files stay the source.** Wikidata's list is clearly weaker for new and little-known titles. The current weights were trained on BitMagnet's TMDB-based matches and IMDb's files, and nobody has checked what those terms mean for weights. If that becomes a concern, weights trained this way do about as well, with more false matches.
