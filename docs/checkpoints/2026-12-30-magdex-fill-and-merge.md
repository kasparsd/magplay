# Filling an index fast, and merging it into another

Date: 2026-12-30. Questions: does a fill keep its pace while it saves, what does it do to the connection, and what does a merge into a large index cost? Everything ran on a Mac with an SSD and a home connection, the fills against the real DHT into new indexes.

## Fill

| Connections | Time | New torrents/min | Queries/min | Peak memory |
| --- | --- | --- | --- | --- |
| 60 | 90 s | 135 | 4,479 | 126 MB |
| 600 | 90 s | 1,430 | 43,511 | 237 MB |
| 600, Node's heap limited as in the image (96 MB) | 75 s | 1,407 | 43,167 | 223 MB |
| 600 | 10 min | about 1,200 | about 39,000 | not measured |

- **The pace holds for ten minutes** after the first, faster one: 330 to 430 torrents every 20 s, with 65 to 73% of the queries answered. Nobody has run it for hours.
- **The connection stayed usable.** No ping was lost. The average was 10 to 23 ms in most samples (10 to 11 before), with a minute of 40 to 140 ms. A 5 MB download took 0.14 to 0.61 s, against 0.18 to 0.21 s before. This is one router; others may cope worse.
- **Stopping drops about 400 finds** at 600 connections: 12,065 were fetched and 11,668 added. These are torrents still being counted, and private or refused ones.
- **An earlier ten-minute run nearly stopped after seven minutes** (1,101 a minute, then 116). It began when a batch was due to be saved, and nothing was saved for minutes, while a 6.4M merge was sorting gigabytes on the same disk. The crawler waits for a slow write, so that is the likely cause; it was not reproduced. All that had been handed over was saved.

Remembering what was asked takes 14 to 20 bytes an entry in typed arrays, against 70 to 125 on the heap in a `Map`. With a 96 MB heap the old way ran out of memory at a million hashes, which is what 600 connections use.

## Merge

| Into | From | Time | Peak memory | Result |
| --- | --- | --- | --- | --- |
| 6.4M torrents | 8,047, from the ten-minute fill | 5.0 s | 180 MB | 2,581 added, 5,454 counts updated, 20 file lists filled in |
| 6.4M torrents | 59,669, half of them known | 18 s; 25 s with the image's heap limit, next to another merge | 224 MB; 147 MB | 29,834 added, 23,868 counts, 193 file lists |
| 60,000 torrents | 6.4M | killed after 590 s, then finished in 493 s | 158 MB with the image's heap limit | complete, `quick_check` ok |

- Merging the same index again changes nothing, and takes 0.5 s for 60,000.
- Words of the added files are found at once: 4 ms for a new file, and an existing search took 17 ms instead of 9 the first time.
- **Temporary disk space is about three times the source**, 6.3 GB for the 2.1 GB index. It holds the file words while they are sorted, which took 78 s there.
- `optimize` was left out: it took 23 s and saved at most a few milliseconds per search.

The image serves with the same memory as before: 73.8 MB idle against 73.5, the mean of four runs.

Not measured: a merge on the NAS, where hard disks will be slower because each source torrent is looked up in the target; and 2,000 connections.
