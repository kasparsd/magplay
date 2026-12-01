# Progressive search results

Status: planned, not started.

## Problem

`createSearch` waits for every source before answering, so one slow indexer holds back all results for up to `SEARCH_TIMEOUT_S` (30 s by default).

## Goals

- Results appear as soon as the first source answers, and the page says which sources are still pending.
- The finished list is the same as today's: same merging, order, warnings and source errors.
- Leaving or replacing a search stops its source requests.
- Rows don't move while someone is using them.

Not in scope: changing the per-source timeout, caching results on the server, and Explore or Title queries.

## Design

### Transport

`GET /api/search` answers with newline-delimited JSON (`application/x-ndjson`). Each line is a complete snapshot, `{ results, sources, pending: string[] }`, and the last line has an empty `pending`. This replaces the single JSON answer; the Search page is its only client.

- Snapshots instead of deltas keep merging on the server and let the client replace its state. A few sources of at most 100 results each make the repeated bytes negligible on a LAN.
- Not `EventSource`: it reconnects by itself, which would run the search again.
- Not one request per source: merging and deduplication would move to the browser.

### Server

- `createSearch` reports a snapshot each time a source settles. It rebuilds the merge from the settled sources in configured order, so the final answer doesn't depend on which source was faster. A duplicate's title or `linkId` may change when an earlier-configured source arrives; earlier link ids stay valid.
- Nothing is sent until one source succeeds. No sources (503) and every source failing (502) therefore keep their status codes and need no in-stream error format.
- The response is `no-store` with `X-Accel-Buffering: no`, so nginx passes lines through.
- Closing the response aborts the pending source requests. A cancelled source is not reported or counted as a timeout.
- Known content warnings apply to every snapshot. A pasted magnet answers with one line. `search.completed` is logged once, and a cancelled search is logged as cancelled.

### Client

- A small reader in `apps/client/src/lib/` turns the response into snapshots, handling lines split across chunks. A stream that ends while sources are pending is an error: shown results stay, with **Search again**.
- Only a finished answer is cached for Back (`resource.ts` needs a way to store one). Returning to an unfinished search runs it again.
- While sources are pending, the status line keeps its spinner: "34 results · waiting for Jackett". Filters work from the first snapshot, and an open filter menu must survive an update.
- "Nothing found" appears only once nothing is pending.
- Whether to label each row with its source counts pending sources too, so rows don't change shape midway.

### When rows may move

Recommended: apply new snapshots live until the person has used the results (scrolled, put focus or the pointer on the list, or changed a filter). After that, hold the newest snapshot behind a **Show 12 more results** button at the end of the status line. That line keeps the button’s height during a search, so the button appearing doesn’t push the list down. Source errors and the pending text always update. [Mocks](../research/resume-and-search/mock.html) compare the options.

Alternatives: always live (simple, but rows move under a finger) or always behind the button (predictable, but an extra tap even when the second source is a second late).

## Todo

- [ ] `createSearch` snapshots and cancellation, with tests: order independence, duplicates arriving late, all failing, abort versus timeout.
- [ ] Streaming response in the search service and route, with tests for status codes and client disconnect; contract types.
- [ ] Client line reader and snapshot handling, with tests for split lines and a cut-off stream.
- [ ] Search page: pending status, the held-update rule, filters during a search, cache of finished answers.
- [ ] e2e with one fast and one delayed fixture source, including keyboard focus staying put and Back.
- [ ] Check streaming through the documented nginx proxy.
- [ ] Update `api.md`, `architecture.md`, `user-interface.md`, `http-caching.md`, `lifecycle.md` and the README's source behaviour; add a release note.
- [ ] Record validation in `docs/checkpoints/`, then delete this plan.
