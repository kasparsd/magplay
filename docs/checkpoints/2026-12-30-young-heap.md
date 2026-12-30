# Constant garbage collection on a NAS

Measured on 2026-12-30 on a QNAP NAS: the `edge` image at `99422d5`, Node 24.24.0, limits of 2 cores and 4 GiB, the built-in index crawling with 6.4 million torrents, and nobody watching.

## The fault

The container used about 200% CPU while idle, for minutes at a time. The previous image (`d746525`) did the same: its main thread and V8 workers had used about 10.6 hours of CPU time in 9.8 hours. A 15 s CPU profile of its main thread was 77% garbage collection. The new image was doing it within two and a half minutes of starting, was quiet between about five and a half and seven minutes, and then started again. Heap in use was 27–50 MiB throughout.

## The cause

From V8's source in Node 24.24.0:

- `Heap::IncrementalMarkingLimitReached()` starts a full collection unless the room left under the old generation's current limit is larger than `NewSpaceTargetCapacity()`, the size of one half of the young generation.
- `MemoryController::BoundAllocationLimit()` sets that limit, after a collection, no higher than halfway between the size in use and `--max-old-space-size`.
- With a 4 GiB container each half may grow to 64 MiB, and it does when enough objects survive collections of the young generation.

With `--max-old-space-size=128` and 25 MiB in use the room is about 50 MiB, so with 64 MiB halves the next collection is due as soon as one ends.

A script in the same image (4 GiB, 1.5 CPUs, linux/arm64) that keeps some data, optionally makes a burst of surviving objects, then allocates lightly for 10 s:

| Options | Kept | Burst | Young generation | Full collections in 10 s | CPU |
| --- | --- | --- | --- | --- | --- |
| `--max-old-space-size=128` | 25 MiB | yes | 128 MiB | 2,661 | 173% |
| `--max-old-space-size=128` | 25 MiB | no | 64 MiB | 0 | 3% |
| `--max-old-space-size=128` | 2 MiB | yes | 128 MiB | 39 | 4% |
| … `--max-semi-space-size=32` | 25 MiB | yes | 64 MiB | 16 | 2% |
| … `--max-semi-space-size=8` | 25 MiB | yes | 16 MiB | 15 | 2% |
| … `--max-semi-space-size=1` | 25 MiB | yes | 2 MiB | 16 | 3% |
| `--max-old-space-size=256` | 25 MiB | yes | 128 MiB | 15 | 2% |

**Why it appeared now.** The heap limit dates from October, but the crawler is what makes the young generation grow. On the development machine the server's own young generation went from 1 to 32 MiB in 85 s with the crawler on and was still growing; with it off the server ran 5 full collections in 100 s. The standalone magdex image already had `--max-semi-space-size=1`; the setting wasn't carried over when the index moved into the server.

## On the NAS

Same image, limits and index; only `NODE_OPTIONS` differs.

| | `--max-old-space-size=128` | … `--max-semi-space-size=8` | … `--max-semi-space-size=1` |
| --- | --- | --- | --- |
| CPU time | 298 s in the first 390 s | 42 s in the first 566 s | 49 s in the first 613 s |
| CPU, 5–10 s samples | 4–19% when quiet, 187–202% when stuck | 4–10%, one of 16% during searches | 4–12%, one of 20% after the searches |
| Full collections in 10 s | 101 (old image), 176 | 0 | 1, then 0 |
| Young generation, committed | 128 MiB | 16 MiB | 2 MiB |
| V8's heap limit (`heap_size_limit`) | 320 MiB | 152 MiB | 131 MiB |
| Resident | 265–316 MiB | 147 MiB | 134 MiB |
| Ten searches, median | 0.93 s (caches were being deleted) | 0.25 s | 0.24 s |

## In a small container

The core image on linux/arm64, 384 MiB and 1 CPU, no network and no built-in index. One run each.

| `--max-semi-space-size` | Anonymous, idle | After 1,000 API requests |
| --- | --- | --- |
| not set | 45 MiB | 49 MiB |
| 1 | 47 MiB | 46 MiB |
| 8 | 60 MiB | 60 MiB |

At 384 MiB Node already limits the young generation to 2 MiB, so 1 changes nothing there, and 8 raises the heap ceiling from 131 to 152 MiB.

## What the crawler allocates

A 45 s allocation profile of the crawler alone on the development machine: 2.7–2.8 MB/s. Building outgoing queries was about 23% of it, and looking up fields in messages about 27%, mostly pairs made for fields that were skipped.

A first prototype (the finished change is measured [separately](2026-12-30-magdex-allocations.md)) copied each query from a template and looked fields up in place. Its output was identical for 60,000 queries and 180,000 lookups.

| | Current | Prototype |
| --- | --- | --- |
| Allocated per packet | 27.7 KB | 16.6 KB |
| Collections in 45 s | 174, 71 ms in all | 129, 61 ms in all |
| CPU | 4% | 4% |

## Not shown

- Playback and conversion with the option, and runs on the NAS longer than about ten minutes (27 minutes with 8).
- Why the fault pauses. V8 shrinks the young generation when little is allocated, which would explain it.
