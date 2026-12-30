# Server resource safeguards

These limits protect a single-user deployment from accidental overload through tabs, rapid retries and abandoned work. They are admission controls, not multi-user scheduling.

| Setting | Default | Meaning |
| --- | --- | --- |
| `MAX_HLS_SESSIONS` | `2` | Retained HLS sessions, including completed output until cleanup. Replacing the same tab's session does not require another slot. |
| `MAX_TORRENT_LOADS` | `4` | Concurrent distinct torrent initialization jobs. Requests for one hash still share one job. |
| `MAX_PROBES` | `2` | Concurrent probes (header reads in Node); requests for the same cached/pending probe share its result. |
| `MAX_SUBTITLE_JOBS` | `1` | Concurrent standalone subtitle conversions. HLS subtitles belong to their existing HLS process. |
| `HLS_MAX_GB` | `8` | Total soft budget for retained HLS output, separate from the torrent cache budget. |
| `MIN_FREE_GB` | `1` | Free space to leave on the filesystem: required to start or continue HLS work. [Torrent eviction](#torrent-cache-eviction) keeps this and a headroom free. |

Job/session limits must be positive integers; storage values must be positive finite numbers. Invalid values fail at startup. The GB values use 1024³ bytes, consistent with `CACHE_MAX_GB`.

Overload returns HTTP **503**, JSON with a useful message, `Retry-After: 5` and `Cache-Control: no-store`. Work is rejected rather than queued indefinitely. Clients must not automatically retry playback POSTs. Close another player, wait for its cleanup, retry explicitly, or use an external player/direct stream.

Before admitting HLS, the server checks session capacity and filesystem free space without terminating an existing session on rejection. Every two seconds it checks total output and free space. If a disk limit is crossed, it stops the largest-output session(s), removes their generated HLS files, and retains a failed status with the disk-limit explanation. Torrent data is **never** deleted by this monitor; [torrent eviction](#torrent-cache-eviction) does that. Published segment sizes are cached to avoid repeatedly statting every immutable segment.

This is a **soft budget**, not an operating-system disk quota: output and other processes can consume space between checks. Use a dedicated filesystem/container storage quota if a hard bound is required. Startup probing/subtitle work and raw downloads can still grow the torrent cache; active torrents remain protected from its LRU eviction. Data kept for seeding is evicted only after all other cache data, oldest first, and never while it is [in use](#torrent-cache-eviction); seeding never lets the cache exceed `CACHE_MAX_GB`. The reserve does not promise a whole-machine free-space guarantee.

## Torrent cache eviction

The engine deletes the data of whole torrents, least recently used first, while the cache exceeds `CACHE_MAX_GB` or its filesystem is short of space. It checks both once a minute, and free space every five seconds. Lowering a limit deletes everything it needs to at once.

The saved `meta.torrent` stays, a few KB to a few MB each. The torrent remains under Recently opened, reopens without waiting for peers to send its metadata, and downloads again from nothing.

**Free space.** Eviction starts when less than `MIN_FREE_GB` plus a headroom is free, and restores that much; the headroom is 1 GiB, or a tenth of a disk smaller than 10 GiB. Conversions stop only below `MIN_FREE_GB` itself, so old torrents go before a conversion does, and a cache limit larger than the disk is safe. The cache gives way first: if other files fill the disk, every torrent not in use loses its data, even when that doesn't free enough. On a disk with little more than 1 GiB free, lower `MIN_FREE_GB`. The status check warns once free space is well inside the headroom, which means eviction isn't keeping up.

**Larger than the limit.** When the newest torrent's data alone exceeds `CACHE_MAX_GB` (of 1 GiB or more), it is kept and not counted, so the others still have the whole limit and it isn't deleted as soon as it is idle. It goes once something else is used after it; free space is still enforced. `cache.limit.exceeded` is logged.

**In use.** A torrent being streamed or loaded, or used in the last two minutes, is never deleted. Players read in bursts, so the second rule is what protects a video being watched or paused with its page open: the page's status poll counts as use. A paused external player, or a hidden tab that the browser has stopped, is protected for two minutes only. A torrent that is loaded but not seeding is also kept from the minute-by-minute limits until it has been idle for `IDLE_TORRENT_MIN`, and seeded torrents go after all others.

The order is the folder's modification time, which use refreshes at most once a minute, so it survives restarts. A folder that can't be deleted is logged (`cache.eviction.failed`) and passed over. Both limits are soft: a torrent in use can grow past them, and downloads continue between checks.

**Clear torrent cache** (Settings → Debug) deletes the data of every torrent that isn't in use, unloading idle and seeding torrents first. Saved settings sit outside the torrent folders and are not touched.

## In-memory caches

Long-running servers keep a few answers in memory. Each one is bounded, and Settings → Debug lists their current sizes next to the busy slots.

| Cache | Bound | Notes |
| --- | --- | --- |
| Probe results | 256 inputs, least recently used out | A file's streams don't change, so only the count is bounded. A failed probe is forgotten so the next request retries. |
| Converted subtitle tracks | 64 tracks and 64 MiB of WebVTT, least recently used out | The newest track is always kept, however big. |
| Search download links | 5,000 opaque link IDs | The links can carry indexer API keys, so they never reach the browser. An evicted ID answers 410 "search again". |
| Explore answers | 200 entries, 60 s (counts 15 min) | Cleared when the built-in index is switched or BitMagnet's address changes. |
| Debug log tail | 200 records and 512 KiB | Sanitized records, each at most 8 KiB; stdout buffering is bounded separately. See [logging](logging.md). |
| Closed player tabs | 1,000 fences of three minutes | See [lifetimes](lifecycle.md). |

These are fixed constants rather than settings: none has needed tuning, and the Debug numbers show whether one ever does.

Keep `HLS_MAX_GB` large enough for expected remux output: HLS retains past segments to support seeking, so pause-ahead throttling alone does not bound a long video's total output. Raising the budget may be preferable to server transcoding; external players use no HLS storage. Observe representative files on the actual server before tuning the defaults.

## Container memory

A memory limit on the container does not make Node stay inside it. On Node 24 (`node:24-alpine`), every limit from 96 MiB through 512 MiB left the V8 heap ceiling at 259 MiB. The ceiling starts to follow the limit only above that (768 MiB → 432 MiB, 1 GiB → 560 MiB). Below the ceiling V8 keeps allocating, and the kernel kills the process before a collection. Node 26 behaves the same (262–268 MiB through 512 MiB). The images therefore set the heap explicitly:

```sh
NODE_OPTIONS="--max-old-space-size=128 --max-semi-space-size=1"
```

In a 384 MiB container that gives a 131 MiB heap ceiling instead of 259 MiB. Setting `NODE_OPTIONS` replaces it, for example on a large host that keeps more in memory. Run outside the images, Node needs the same option in any container of 512 MiB or less. 128 MiB of heap is enough for this server.

`--max-semi-space-size=1` caps the young generation, where new objects start, at two halves of 1 MiB. Node picks that by itself at 384 MiB, but with a 4 GiB limit each half may grow to 64 MiB, and that clashes with the heap limit. V8 starts a full collection when the room left under its current limit is smaller than one half, and after each collection it sets that limit no higher than halfway between what is in use and the maximum. With 25 MiB in use and a maximum of 128 MiB the room is about 50 MiB, so once a half reaches 64 MiB the next collection is always due. On a NAS that ran 10–17 full collections a second on a nearly empty heap and kept two cores busy for minutes at a time. The built-in index sets it off, because its crawler allocates all day and the young generation grows to fit. With the cap the same server stays at about 4–12% of a core ([checkpoint](checkpoints/2026-12-30-young-heap.md)). Raising the heap limit to 256 MiB would also avoid it, at the cost of memory. Setting `NODE_OPTIONS` replaces both, so pass both. How to allocate less in the first place is in [contributing](contributing.md#memory-in-busy-code).

**Compile cache.** Node runs the TypeScript directly, and its type stripper takes about 8 MiB of anonymous memory in every thread that loads a `.ts` file. The images set `NODE_COMPILE_CACHE` and start everything once during the build, so the code is already stripped and the stripper isn't loaded. In the core image on arm64 that took an idle server from 46 to 38–41 MiB, and one with the built-in index crawling from 64–67 to 51–54 MiB. An esbuild bundle saved the same, and Node 26 alone about 2 MiB. Node ignores the cache when it is started with other V8 flags, such as `--expose-gc`, or as another user; heap size flags are fine. Then everything still runs, for the old amount of memory. Measure with that in mind: `measure-memory.mjs` passes `--expose-gc`, so its figures don't include this saving.

The rest is memory Node does not count as heap: byte buffers, the codec workers, and freed pages the allocator keeps instead of returning. Measured in the core image in a 384 MiB container on linux/arm64, with one torrent of a 120 s 1080p H.264/AC-3 file (89 MiB) streamed from a local peer ([checkpoint](checkpoints/2026-10-24-memory-caps.md)):

| | Anonymous | Of which array buffers |
| --- | --- | --- |
| Idle, no peers | 46 MiB | 1 MiB |
| Streaming the file over `/raw`, peak | 141–160 MiB | up to 92 MiB |
| Settled after streaming | 134–140 MiB | 89 MiB, nearly all garbage |
| After a collection | 56 MiB | 5 MiB |
| A Node remux of 60 s, peak | 175–186 MiB | 70 MiB at the end |

The V8 heap stayed below 30 MiB used throughout. Resident adds about 60 MiB of mapped files, mostly the Node binary, which the kernel can drop. Virtual size is about 9 GB and is not RAM.

What holds the bytes:

- **Node remux:** its `/raw` read cache is 16 MiB, and the output keeps only the unsent part of the box being written. Before those limits (48 MiB, and a buffer that kept every size it had grown to) the same remux peaked at 271–299 MiB.
- **Torrent pieces:** none are kept in memory after a read; the OS page cache serves re-reads. WebTorrent's default of 20 pieces kept 77 MiB of 4 MiB pieces after streaming (126 MiB anonymous after a collection), and a small cache reads far more than it serves: it reads a whole piece for each 16 KiB peer request that misses ([checkpoint](checkpoints/2026-12-28-upload-reads.md)).
- **Garbage:** pieces that were read and sent stay allocated until V8 collects them, and an idle V8 does not, so resident memory after streaming reads about 85 MiB higher than what the server holds. V8 collects once external memory passes its threshold, so a container limit reclaims it.

Streaming does not add to this with the file's size: a chunk is released once it is sent. With an 887 MiB file in the same 384 MiB limit, peak anonymous memory was 334 MiB while downloading from a fast local peer, 120 MiB reading it back and 178 MiB in a Node remux ([checkpoint](checkpoints/2026-11-29-stream-memory.md)). The download figure varies widely between runs: from the same unthrottled peer, 8 of 12 later downloads exceeded 384 MiB and were OOM-killed, while at 20 MB/s five runs stayed at or below 112 MiB ([checkpoint](checkpoints/2026-11-29-node-26-images.md#memory-through-one-torrent)). The short file above is too small to show growth, so measure changes to the read path with `--seconds=1200`. Anything that waits on each chunk must not attach to a promise that outlives the chunk: on Node 24, `Promise.race` against a pending abort promise kept every byte a stream had sent.

A container's memory figure also counts the file cache of torrent data it has read or written (RouterOS shows it in `memory-current`). The kernel reclaims it, so a high total with a small `RssAnon` in `/proc/1/status` is normal.

For one Node remux, give the container 384 MiB and no extra swap (`mem_limit` and `memswap_limit`, or `docker run --memory=384m --memory-swap=384m`). That leaves about 200 MiB above the remux peak, but is not enough for a download as fast as a local peer can send, so give a host on a fast swarm more; real swarms, seeking and several torrents were not measured. It is not a budget for an ffmpeg transcode, which runs in another process. `tools/scripts/measure-memory.mjs --image=<image>` repeats the measurement.

### Memory check in CI

The `memory` job in `test.yml` builds the core image for the commit and for its base (the pull request's base, or the previous `main`), and measures both on the same runner with the same script: an 887 MiB file in a 768 MiB limit, from a peer throttled to 20 MiB/s. The job summary shows each phase's peak anonymous memory and whether it improved or got worse (at least 15% and 50 MiB, above the [measured noise](checkpoints/2026-11-29-ci-memory-check.md)); a worse phase also raises a warning on the run. The job fails only when this commit's server fails, for example by running out of memory. The two results are kept as the `memory-results` artifact.

Deleting unused files from `node_modules`, which the image build does, changes the image size and not this resident set. Node does not map a file until it imports it. The heap-ceiling measurements are in [the 2026-10-19 checkpoint](checkpoints/2026-10-19-node-container-memory.md), taken on `node:24-alpine`. The image has since switched to Alpine's `nodejs` package ([image size](checkpoints/2026-10-19-docker-image-size.md)). A host with real peer counts, including MikroTik, is still an open check ([roadmap](roadmap.md)).
