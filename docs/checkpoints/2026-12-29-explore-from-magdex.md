# Explore from the built-in index

All 6,381,770 torrents from the NAS's BitMagnet on an Apple Silicon Mac, with IMDb's real files of the same day served locally. Nothing here ran on the NAS.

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

**Model:** 91.7% found and 99.9% correct on 1,854 releases with a known IMDb id, against 81.9% and 99.2% for BitMagnet. [The plan](../plans/magdex-explore.md) has the other variants.

Checks: 550 unit tests, the peer tests, 131 browser tests, types and lint passed.
