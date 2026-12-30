# Fewer short-lived objects in the magdex crawler

Measured on 2026-12-30 on the development machine. The crawler creates objects for every packet, all day. They are garbage, not a leak, and the collections were already cheap; this makes fewer of them.

## Each change

Node 26.15.1 with `--max-semi-space-size=1`, against a simulated DHT in the same process: 3,000 queries a second, 70% answered, no metadata connections. Every version got replies from the same generator. Each row includes the ones above it. Two runs, which differed by at most 2% in allocation and 5% in CPU; the figures are their means.

| | Allocated per query | CPU per query | Young collections per 10,000 queries |
| --- | --- | --- | --- |
| Before | 25.4 KB | 78 µs | 356 |
| `get()` compares keys in place | 18.1 KB | 73 µs | 298 |
| Queries are copied from a template | 12.1 KB | 70 µs | 223 |
| One timer sends the waiting queries, and one expires those sent | 9.2 KB | 56 µs | 125 |
| Distances are compared as numbers | 7.8 KB | 56 µs | 102 |

A lookup took 15.2–15.5 queries in every version.

## On the real network

The crawler with its store and an empty index, in the core image (Node 24.24.0), old and new side by side for 45 s.

| | Before | After |
| --- | --- | --- |
| Packets per second | 101 | 102 |
| Allocated per packet, everything included | 30.0 KB | 13.0 KB |
| Collections | 186, 85 ms in all | 93, 55 ms in all |
| CPU | 5% | 4% |

## What behaves differently

A query that its lookup no longer needs is dropped without using up a turn to send. Before, its turn passed unused.

The first 48 bits of a distance are compared as a number and the rest only on a tie, because nodes close to a hash can share more than that.

## Not shown

The NAS, and a crawl of more than a minute. What is left is spread thin: the largest part is under 1 KB per query.
