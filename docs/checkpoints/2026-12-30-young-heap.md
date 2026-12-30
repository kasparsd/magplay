# Constant garbage collection on a NAS

Measured on 2026-12-30 on a QNAP NAS: the `edge` image at `99422d5`, Node 24.24.0, limits of 2 cores and 4 GiB, the built-in index crawling with 6.4 million torrents, and nobody watching.

## The fault

The container used about 200% CPU while idle. The previous image (`d746525`) did the same: its main thread and V8 workers had used about 10.6 hours of CPU time in 9.8 hours. A 15 s CPU profile of its main thread was 77% garbage collection. The new image was doing it within two and a half minutes of starting, stopped by about five and a half minutes, and started again at about seven.

V8's young generation had 128 MiB committed and almost nothing in it. With the old space that came to 169–195 MiB, above `--max-old-space-size=128`. The likely reading is that V8 counts that committed space when it decides whether the heap is near its limit, so each collection left it due for another. This was not confirmed in V8's source.

## The change

`--max-semi-space-size=8` added to `NODE_OPTIONS`; same image, limits and index.

| | `--max-old-space-size=128` | with `--max-semi-space-size=8` |
| --- | --- | --- |
| CPU time | 298 s in the first 390 s | 42 s in the first 566 s |
| CPU, 5–10 s samples | 4–19% when quiet, 187–202% when stuck | 4–10%, one of 16% during searches |
| Full collections in 10 s | 101 (old image), 176 | 0 |
| Young generation, committed | 128 MiB | 16 MiB |
| V8's heap limit (`heap_size_limit`) | 320 MiB | 152 MiB |
| Heap in use | 27–50 MiB | 27–31 MiB |
| Resident | 265–316 MiB | 147 MiB |

The same ten searches took a median of 0.93 s before and 0.25 s after, but the runs aren't comparable: caches were being deleted and other requests were running during the first.

## In a small container

The core image built with the change on linux/arm64, 384 MiB and 1 CPU, no network and no built-in index. One run each.

| `--max-semi-space-size` | Heap ceiling | Young generation after an allocation script | Anonymous, idle | After 1,000 API requests |
| --- | --- | --- | --- | --- |
| not set | 131 MiB | 2 MiB | 45 MiB | 49 MiB |
| 1 | not measured | not measured | 47 MiB | 46 MiB |
| 8 | 152 MiB | 16 MiB | 60 MiB | 60 MiB |

With 4 GiB instead, the ceiling is 320 MiB without the option and 152 MiB with 8. The compile cache is still used with the option set.

## Not shown

- `--max-semi-space-size=1` on the NAS. It would cost small containers nothing, if it also stops the collections there.

- An allocation script in the same image, on the NAS, grew the young generation to 128 MiB without the option and 16 MiB with it, but did not reproduce the constant collections. Only the real server did.
- Playback, conversion and streaming memory were not measured with the option, nor was a run longer than ten minutes.
