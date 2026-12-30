# Architecture review, 2026-12-30

Evidence for [the cleanup plan](../plans/architecture-cleanup.md) and the [framework decision](../architecture.md#framework-and-browser-media-triggers). Reviewed at `da30949` on a 10-core Mac. The findings come from reading the code, except where marked reproduced or measured.

## Tests

| Run | Result | Time |
| --- | --- | --- |
| `npm test` | 560 passed | 11.1 s, of which compressing assets is 4.0 s, bundling 0.5 s and the tests 6.6 s |
| Chromium, 1 worker (today) | 135 passed | 308 s |
| Chromium, 4 workers | 135 passed | 127 s |
| Chromium, 4 workers, `--fully-parallel` | 135 passed | 109 s |

The parallel runs were made once each, so they show it works, not that it is free of flakes. Half of the serial time is two files: `player-wait` (87 s) and `reconnect` (62 s).

## Reproduced

- **Two built-in index switches.** With the settings answer changed between two reads and a window focus, Settings had two elements with the id `setting-magdex-enabled`, one off and one on.
- **Expired link beats a known info hash.** `addTorrent()` with a valid info hash and an unknown `linkId` fails with "This search result has expired. Search again."
- **`S1` is not a series.** magdex's `classify()` gives `Show S1 1080p` category 2040 (film) and `Show S01 1080p` 5040 (series).

## Client size

| Page and view code, lines | 2026-10-23 | Now |
| --- | --- | --- |
| Player | 769 | 798 |
| Settings | 831 | 1,058 |
| Catalog pages | 739 | 999 |
| Shell and shared UI | 706 | 1,405 |
| **Total** | **3,045** | **4,260** |

The first three rows use the October grouping. The files behind October's shell figure are inferred, so that row is less certain. The growth is features (filters, users, undo, avatars), and most of it is in shared modules rather than repeated per page.

## Settings in Svelte 5

The whole page was ported in a throwaway copy, keeping markup and behaviour, with the browser specs as the judge. It was not kept.

| | Vanilla | Svelte 5.63 |
| --- | --- | --- |
| Lines without blanks and comments | 746 in 2 files | 877 in 26 files |
| JavaScript for the page, gzip | 23.9 kB | 56.5 kB |
| of which a second Svelte page would share | none | about 29 kB |
| Client build | 0.25 s | 0.52 s, with a 54-line build script |
| Settings, Review and Pages specs | 38 passed | 38 passed |

- **Gone:** the error and readout maps, `syncPresentation()`, manual redraws and their focus guards, and the duplicate-switch bug.
- **Stayed:** loading, saving, refreshing, validation, the save lock, and every pure module.
- **New:** counters that recreate controls, a held-back status copy so editing isn't interrupted, an `$effect.pre` to freeze the log, and separate type checking and linting for `.svelte` files.
- Some of the added lines come from splitting two files into 26. Settings is one page; the Player and the catalog pages were not ported.

## Fixes

The ten bugs, fixed on 2026-12-30. The eight in code each have a test that failed first; the other two are documentation and scripts.

| Bug | Now |
| --- | --- |
| Two built-in index switches | A change made elsewhere redraws the whole card |
| Settings unlocked during a save | Rules and status redraws wait for the save |
| Expired link beats a known info hash | The link is used only when there is no magnet or info hash |
| Torrent lookup and history write on every Jellyfin Range request | Only the first request does them; the list of what is playing is bounded |
| Truncated `meta.torrent` | Ignored and saved again, through a temporary file and a rename |
| Late Explore failure drops a newer answer | A failure removes only its own entry |
| Base32 magnets have no info hash | `magnetInfoHash()` in `release-info` reads both forms |
| `S1` filed as a film | One digit counts as a season once the torrent is known to be a video, so "Galaxy S9" is not a series |
| `TORZNAB_NAME` has no effect | Removed from the docs and examples; the name field was dropped on purpose in `cd6a73b` |
| Broken scripts | `check-docker.mjs` matches today's status and `/raw` address and runs in CI on the core image; `player-screenshots.mjs`, written for the old player, is deleted |

Results: 567 unit, 6 peer, 137 Chromium (4 workers, fully parallel, 1.7 min) and 6 WebKit tests, type check and lint pass. `check-docker.mjs` passes on a locally built core image (arm64). The full image and the new CI step have not been run, and no real Jellyfin app was tried.

## Not covered in the review

Devices, Safari, the real server, CI job times, and the cost of scanning a large cache. The WebKit and peer suites were not run until the fixes.
