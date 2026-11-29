# Memory check in CI — 2026-11-29

The job is described in [Memory check in CI](../resources.md#memory-check-in-ci).

Local runs on macOS, Docker 29.9.3, linux/arm64, `measure-memory.mjs --seconds=1200 --memory=768m`, the core image of c14b7de. "Old reader" is the same image with `engine.ts` from before that commit. Other Docker measurements ran on the machine during some of these.

| Peak anonymous, MiB | Unthrottled peer, 4 runs | Peer at 20 MiB/s, 3 runs | Old reader, 20 MiB/s |
| --- | --- | --- | --- |
| Idle | 56–64 | 58–62 | 61 |
| Stream from the peer | 133–351 | 113–146 | **743, OOM-killed** |
| Stream from the cache | 90–110 | 110–130 | not reached |
| Node remux | 187–190 | 189–200 | not reached |

The peer is throttled because of the first column. With it throttled, no phase spread more than 33 MiB across the three runs, so a change is reported from 50 MiB and 15%. Not yet seen: a run on a GitHub runner (amd64, Linux Docker).
