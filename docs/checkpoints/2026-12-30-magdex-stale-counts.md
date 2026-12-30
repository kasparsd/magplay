# Old seeder counts in magdex

Date: 2026-12-30, on a Mac with a home connection, against a day-old copy of the 6.4M-torrent index. 6.38M of its torrents came from a BitMagnet import with counts of unknown age. How other indexers deal with this was read from their source.

## Are old counts right?

80 random torrents of each group, counted again with a full count:

| Seeders in the index | Has seeders | Only leechers | Nobody | No answer |
| --- | --- | --- | --- | --- |
| 5 or more | 78 | 1 | 1 | 0 |
| 1 to 4 | 66 | 5 | 2 | 7 |
| 0 | 8 | 35 | 0 | 37 |

In a second sample of 80 with 0 seeders, 26 got no count; for 11 of these some node did return peers.

## What does it mean that a hash is listed?

libtorrent forgets a peer 45 minutes after its announce and may list the same sample for 6 hours. In 70 s, 2,673 indexed torrents were listed, 737 of them with 0 or unknown seeders. One query to the listing node showed that 117 of the 737 had seeders.

That one query is no count: over 103 torrents it saw 279 seeders where full counts saw 7,186, for example 0 of 234. BitMagnet counts this way, so imported counts are probably too low.

## The built version

In 85 s on a copy of the index, 1,929 listings were of indexed torrents. 17 torrents were counted again, all of which had 0 or unknown seeders, and 6 turned out to have some. All 17 counts were saved. Finding new torrents went on meanwhile (89 fetched). Not run on the NAS or a router; what the recounts add to its disk writes is not measured.

On a new, empty index, 324 torrents were added in 3 minutes with a restart halfway, and none was seen again. Recounts start there once counts are 30 days old.

## Other indexers

- BitMagnet counts a torrent again when it is listed and its count is over 30 days old. No removal of dead torrents was found, and its maintainer [advises against](https://github.com/bitmagnet-io/bitmagnet/issues/283#issuecomment-2414002581) deleting by seeders.
- Tribler checks its most seeded and longest unchecked torrents, and writes 0 when nobody answers.
- Torrent Paradise asks trackers, from every 2 hours to every 120 days depending on the seeders.
