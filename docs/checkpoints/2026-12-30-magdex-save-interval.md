# How often magdex saves what it finds

Date: 2026-12-30. Question: how much less is written to the disk when finds are saved less often?

600 torrents were added to copies of the 6.4M-torrent index on a Mac, as if 60 were found a minute for ten minutes. Names came from the index and file paths were invented, so the sizes are approximate. Counted are the bytes SQLite writes to its log and to the index; the file system and the drive add their own. Seeder counts that are refreshed and later merges of the full-text index are not included.

| Saved every | Log, 10 min | Index, 10 min | A minute, 8 MB log | A minute, 32 MB log |
| --- | --- | --- | --- | --- |
| 5 s (before) | 23.5 MB | 10.3 MB | 3.38 MB | 3.26 MB |
| 10 s | 19.1 MB | 10.7 MB | 2.98 MB | 2.86 MB |
| 60 s (built) | 11.8 MB | 9.6 MB | 2.14 MB | 2.09 MB |
| 5 min | 9.3 MB | 9.0 MB | 1.83 MB | 1.80 MB |

A torrent waiting to be saved takes about 3 KB of memory: 14 KB in all at 5 s, 173 KB at a minute, and 1.4 MB at the limit of 500.

Not measured on the NAS or a router.
