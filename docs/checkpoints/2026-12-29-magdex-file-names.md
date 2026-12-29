# magdex with file names

All 6,374,903 torrents from the NAS's BitMagnet on an Apple Silicon Mac, warm file cache. The file lists are partly made up: 68,068 are real, and the other 3.3M torrents with 2 to 50 files got the list of a sampled torrent of about the same size, with rare words varied. So sizes and times are close to what real lists would give, but **the number of hits is not**. Nothing here ran on the NAS.

| | Names only | With file names |
| --- | --- | --- |
| `index.db` | 1.14 GB | 1.79 GB |
| – torrents table | 687 MB | 807 MB |
| – name index | 234 MB | 245 MB |
| – file index | – | 510 MB, 18.5M entries for 3.0M torrents |
| Import | 4 min 8 s and 4 min 44 s in two runs, with other work going on | 7 min 50 s more for 38.9M files, 140 MB peak |
| Server memory (RSS) after 18 searches | 110 MB | 115 MB |

Compacting the database after the import (`VACUUM`) saved about 100 MB; the import doesn't do it, because it needs the space twice and rewrites everything. The memory row was measured just before common words were left out.

## Searches

Median of 7, and 8 KB pages read with an empty 8 MB cache, which is what a hard disk would notice.

| Search | Names only | With files | Pages, names | Pages, with files |
| --- | --- | --- | --- | --- |
| `big buck bunny` | 1 ms | 4 ms | 86 | 225 |
| `sintel` | 0.2 ms | 0.2 ms | 57 | 65 |
| `night of the living dead 1968` | 8 ms | 13 ms | 251 | 332 |
| `nasa documentary 1080p` | 3 ms | 8 ms | 118 | 384 |
| `charlie chaplin modern times` | 0.3 ms | 1.5 ms | 25 | 170 |
| `tears of steel` | 2 ms | 3 ms | 86 | 124 |
| `1080p` | 2 ms | 2 ms | files not read | files not read |
| `the` | 3 ms | 3 ms | files not read | files not read |

Common words ("of", "the") are not indexed or looked up for files. With them, `night of the living dead 1968` took 76 ms and 1,365 pages.

## Why BitMagnet found more

Of 192 results in 8 searches that only BitMagnet had: 75 had all words in one file name (or that and the torrent's name), 82 had them scattered over different files, 26 matched TMDB titles or genres, and 9 had joined words such as `BigBuckBunny`.

`breaking bad s01` found 76 torrents by exact words and missed 65 single episodes; it now finds both.

## Live crawl

85 seconds on the live DHT with the new parser: 41 torrents, 17 with searchable files, none v2-only and none private. Too few to say how common those are. At most 9 ms to prepare one torrent's file names.
