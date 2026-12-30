# How fast magdex finds torrents

Measured on 2026-12-30 on a Mac on a home connection, against the real network. Hashes in a day-old copy of the NAS's index (6.4M torrents) were skipped, so what is left is as hard to get as on the NAS, where the crawler of that day found 15–16 torrents a minute. Versions in a table ran side by side. Not yet measured on the NAS or a router.

## Scrapes hide the peers

The crawler set `scrape` on every `get_peers`, to get peers and counts in one query. libtorrent answers such a query with counts and leaves the peers out ([`dht_storage.cpp`](https://github.com/arvidn/libtorrent/blob/RC_2_0/src/kademlia/dht_storage.cpp)). Of 255 replies with counts none had peers; the same nodes gave peers for 238 of those hashes when asked without it.

## Results

| 185 s | Torrents found | Queries per torrent |
| --- | --- | --- |
| Search of the network, with `scrape` (before) | 50 | 380 |
| The same without `scrape` | 159 | 95 |
| The node that listed the hash, then a search if it has no peers | 151 | 79 |
| Only the node that listed the hash | 183 | 25 |

These leave out the full count. The listing node alone saw 15 seeders over 22 torrents where a search saw 353, so each torrent that was fetched is counted with a search.

| 170 s, two copies of each | Torrents found | Queries per torrent | Average open connections |
| --- | --- | --- | --- |
| Listing node and full count, torrents wait while holding a connection | 148, 111 | 49, 63 | 42, 39 |
| Torrents wait in line without one (built) | 216, 281 | 46, 36 | 60, 59 |

The finished version against `main` for 95 s: 110 torrents against 30, 57 queries each against 334, 68 with a video against 15, and at most one connection at a time to an address against five.

In the version without a line, 17 of the 56 connections in use were held by torrents whose peers were all in use or resting, and 68 of 634 failures were such torrents giving up.

A review then found that torrents gave up after a minute in line even when only connections were short, and that one node listing hundreds of made-up torrents at one dead address filled the line: in a simulation none of 20 real torrents was found in 80 s. The time limit was replaced by a limit of ten waiting peers for each address, and of 100 hashes from one reply.

## Tried and left out

- **A list of good peers.** Peers that had worked before were reachable again 84% of the time, but torrents with one were fetched no more often (8% against 7%).
- **Torrents with the most peers first.** 192 torrents against 129 in 175 s, but with 1.9 times the queries and 1.4 times the connections; the yield per connection was the same. One node's peer count is also easy to fake.
- **Saving first and counting later.** No faster, writes most torrents twice, and loses counts when the queue is full or the process restarts.
- **uTP.** Of 919 peers, 156 answered over TCP and 101 over uTP, only 8 of them not over TCP.
- **Connecting for longer than 2 s.** 458 of 462 successful downloads had connected within 1.5 s.

## Open

- Skipping peers that failed lately was only tried together with other changes.
- 100,000 tried hashes now last for less than an hour, not the four that `TRIED_FOR` allows, so failed ones are asked for again sooner.
