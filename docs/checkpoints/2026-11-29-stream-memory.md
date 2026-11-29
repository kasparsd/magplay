# Streaming memory growth — 2026-11-29

The operating guidance is in [Container memory](../resources.md#container-memory).

## Symptom

RB5009UPr+S+ (arm64, 1 GiB), RouterOS 7.25.2, `magplay-core:edge` reporting 0.5.0, installed as an app with no memory limit. Process memory from `/proc/1/status`, cache from the container's `memory.stat`, sampled each second.

| Step | magplay anonymous | File cache |
| --- | --- | --- |
| Idle | 174 MiB, 13 MiB in swap | 501 MiB |
| One `/raw` read of 952 MiB of downloaded data in 50 s | about 775 MiB, 400 MiB in swap | about 20 MiB |
| Next request, a download | fell to 104 MiB, 80 MiB in swap | 64 MiB |
| 305 MiB downloaded while streaming | 420 MiB | 365 MiB |

The container stayed healthy with no OOM kill. A cached torrent's load (its data re-checked, 25 s) peaked about 120 MiB above idle and fell back.

## Cause

The engine's file reader raced every chunk against one "cancelled" promise that stayed pending for the whole read. Each `Promise.race` adds a reaction to that promise, and on Node 24 (24.21.0 and 24.22.3 here) those reactions kept every yielded chunk reachable until the read ended. Node 26.13.1 does not keep them, so the growth did not show on the development machine's default Node. Plain buffer allocation and dropping on Node 24 is collected normally.

Each chunk now waits on its own promise with its own abort listener (`packages/torrent-engine/src/engine.ts`). A test holds a read open, collects, and checks the yielded chunks are gone; before the fix it kept 24 of 24 on Node 24.

## Results

Node 24.21.0 on macOS, `--max-old-space-size=128`, a 1.5 GiB file with 2 MiB pieces already on disk. Peak array buffers:

| Read | Before | After |
| --- | --- | --- |
| Engine, 1,400 MiB of a partly downloaded torrent | 1,410 MiB | 60 MiB |
| `/raw` over loopback, 1,000 MiB, unlimited client | 1,012 MiB | 78 MiB |
| `/raw` over loopback, 1,000 MiB, client at 20 MB/s | 1,004 MiB | 54 MiB |

Core images (Alpine Node 24.22.3, linux/arm64, Docker 29.9.3), `tools/scripts/measure-memory.mjs --seconds=1200`: an 887 MiB file with 4 MiB pieces, no extra swap. "Before" is the same build with the old `engine.ts`.

| Peak anonymous, MiB | Before, 1,024 MiB limit | After, 1,024 MiB limit | After, 384 MiB limit |
| --- | --- | --- | --- |
| Idle | — | 61 | 48 |
| Stream from the peer | **OOM-killed** | 347 | 334 |
| Stream from the cache | not reached | 129 | 120 |
| Node remux, 60 s | not reached | 191 | 178 |

## On the router with the fix

The same router, running the `edge` image of the fix. The torrent was loaded first, then one `/raw` read of 1.5 GB of downloaded data.

| | Before | After |
| --- | --- | --- |
| Read | 952 MiB in 50 s (cut off) | 1,431 MiB in 29 s |
| Peak anonymous, sampled each second | about 775 MiB | 112 MiB |
| Peak resident (`VmHWM`) | 786 MiB | 176 MiB |
| Swap | up to about 400 MiB | 0 |
| File cache | fell to about 20 MiB | stayed at 515–560 MiB |

No OOM kill, and the container stayed healthy. A download could not be measured: the swarms gave 5 MB or nothing in a minute.

## Downloading from a fast peer

Later runs of the same fixed build with an unthrottled local peer did not stay near 340 MiB: at a 384 MiB limit one of three runs was OOM-killed during the download and the others peaked at 230 and 274 MiB; at 768 MiB four runs peaked at 133, 151, 206 and 351 MiB. The old build was OOM-killed at 768 MiB too. What the download holds was not broken down.

## Not covered

A download on the router, several streams, ffmpeg sessions and a swarm faster than the router's.
