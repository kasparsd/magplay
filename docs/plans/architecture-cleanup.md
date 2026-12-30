# Architecture cleanup

Status: phase 1 done, the rest not started. Priorities are roadmap items 6, 8 and 19–21. Evidence and measurements: [the 2026-12-30 review](../checkpoints/2026-12-30-architecture-review.md).

## Goal

Fix the bugs the review found, make the test suites fast enough to run on every change, give each piece of state one owner, and remove copies that have drifted apart. The structure itself is sound: packages match their documented boundaries, long-lived state is mostly bounded and closed, and the client's pages share their request, cache and URL helpers. This is repair and trimming, not a redesign.

## Decisions

- **No UI framework for the web client.** A Svelte 5 port of Settings, the page with the most to gain, passed every test but was larger in code and download ([decision](../architecture.md#framework-and-browser-media-triggers)).
- **Tests before refactors.** Phases 3 and 4 lean on the browser suite, so it gets faster first.
- **Server refactors wait for the [Rust rewrite](rust-server-rewrite.md) gate.** That plan replaces `apps/server`, `playback`, `torrent-engine` and `indexers`. Bugs in them are fixed now; splitting their files is done only if the rewrite is dropped. The client, `api-contract`, `release-info`, magdex and the browser suite survive either way.
- **Not worth doing:** splitting `magdex/src/store.ts`, sharing code between the two Dockerfiles, sharing helpers between `apps/magdex` and magplay (it must stay separable), a shared package for the two 20-line `limits.ts` copies, or one generic bounded-map class for caches that differ on purpose.

## Phase 1: bugs

Done 2026-12-30 ([validation](../checkpoints/2026-12-30-architecture-review.md#fixes)).

## Phase 2: fast, shared tests (roadmap 19)

Targets on the development machine: browser suite under 90 s (308 s today), `npm test` under 6 s (11 s today).

- [ ] **Browser workers.** Each worker already has its own server, port, database and media; the comment in `playwright.config.js` saying otherwise is wrong. Use 4 workers locally with `fullyParallel` (measured 109 s), and start CI at 2. First fix the tests that rely on order: `playback` counts `hls.run.started` in the whole worker log, `pages` asserts only if the torrent happens to be unloaded, `builtin-index` assumes nothing changed `magdex.enabled`, and `settings` leaves its changes behind. Restore settings in the fixture. Repeat the full run at least five times before relying on it.
- [ ] **Waits.** Drive status polls with `page.clock` in `player-wait` and `player-chrome`; shorten the real playback in `reconnect`; fail `/raw` with a 404 instead of an abort in `core-playback`, if the same error shows.
- [ ] **Unit suite.** `npm test` builds the client without compressing it (4 s). Then the slow three: the throttled reader (5 s), the four sequential server starts in `main.test.ts` (2.2 s), and every assigned character in `store.test.ts` (2.4 s; keep the whole basic plane and sample the rest).
- [ ] **One test kit.** `tempDir`, `serve`, `until`, `freePort`, `startApp`, `fakeIndexer` and `cacheTorrent`, used by unit, integration, browser and WebKit tests and by `tools/scripts`. There are about 25 copies of the temporary directory alone, and the copies have drifted: some let the developer's own `MAGDEX_*` settings into the test server. Move specs over file by file.
- [ ] **Remove what adds nothing.** Asserts that Node has no `document`, a test that repeats three schema labels, checks of an exact 8 px gap, and browser tests whose behaviour the controller's unit tests already cover. Read both sides before deleting; keep one real-browser case per behaviour.
- [ ] **Fill the gaps.** Jellyfin playback, progress reporting and who may change whose settings; `/raw` and `/tar` range handling; playlists; status checks; subtitle choice in the controller. Write these against HTTP where possible, so they can also judge a Rust server.
- [ ] **CI.** Type check and lint once instead of on both Node versions, cache the Playwright browsers, and skip the magdex, memory and browser jobs when nothing they use changed (job conditions, so required checks still report).

## Phase 3: client state (roadmap 6)

- [ ] **Settings.** One model holds saved values, draft, errors, debug and status; each row is an object with `update()`, and sections redraw through `parts()`. Removes the `errorSlots` and `readouts` maps, `syncPresentation()`'s DOM lookups, the focus and open-disclosure guards, and the lock that remembers which controls it disabled. Split into the model (tested in Node), rows, sources and page.
- [ ] **Player controller** (1,234 lines). Move out subtitles, then progress and resume, then the direct, HLS and browser-remux loaders. Keep phase, start and stop, lifetimes and recovery together. Do each separately, with the lifetime tests unchanged.
- [ ] **Users** are fetched once per page and shared by the avatar, preferences and Settings.
- [ ] **Small copies.** One `errorMessage()`; `api()` keeps an error's `fields`, so Settings stops calling `fetch` itself; one status dot, back link and search-cache invalidation; `count()` for every plural; `requireElement()` everywhere.
- [ ] **Title and Explore** use `createCache` and `urlState` like Search.
- [ ] **Lint rule** against module-level `let` in page files and against reading UI state from the DOM, added after the above.
- [ ] **Page header.** The six HTML pages repeat it. Inject it at build time only if it keeps changing.

## Phase 4: server state (roadmap 8 and 20)

- [ ] **Saved torrent facts** (roadmap 8). One cache of parsed `meta.torrent` files, keyed by modification time, answers the content warning for Search, Explore, Title and Recently opened. It replaces `knownWarning`, which is empty after a restart, and stops `/api/recent` parsing every saved torrent on each home page load.
- [ ] **Setting changes.** `app.ts` and `status-checks.ts` hold hand-written lists of keys to react to; `ffmpegPath` can't change, and `content.showAdult` is missing, so Explore's cache can outlast that setting by a minute. Use one table typed by setting key.
- [ ] **Disk measurement.** Eviction and the status check each walk the whole cache. Measure on the real cache first; share one measurement if it matters.

Only if the Rust rewrite is dropped:

- [ ] `playback/media.ts` into decision, ffmpeg and media tools; delete its four unused aliases.
- [ ] `torrent-engine/engine.ts`: reads and resume data first, then seeding.
- [ ] `playback/hls.ts`: CPU and speed measurement first. A separate segment store is riskier and optional.
- [ ] `http/jellyfin.ts` into data shapes, item registry and routes, if Jellyfin support stays.
- [ ] Use the `api-contract` types in `indexers`, `torrent-engine` and `release-info` instead of repeating them.

## Open questions

- The Rust plan's module list has neither the Jellyfin API nor the built-in index, both added since. Settle that before phase 0 of that plan ends.
