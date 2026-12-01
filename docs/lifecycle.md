# Targeted player lifecycle handling

The player stays imperative in `apps/client/src/player.ts`; no controller/framework migration is required for these fixes.

- Each page activation owns an AbortController for title/probe requests, playback requests and status polling. `pagehide` aborts them. A restored document starts one new polling loop with a fresh activation/tab ID.
- Pausing a video that has been playing keeps it loaded for `PAUSE_GRACE_MS` (60 s); status polls keep its session alive meanwhile. Then, or at once for a start still being waited for, an audio switch or `pagehide`, `PlaybackController.stop()` releases the playback: it aborts the pending probe and playback requests, tears down hls.js, the browser remux and the media element's source, stops the known session and closes the tab ID so a request still in flight cannot start one; Play uses a new tab ID. The torrent download follows from the closed readers: a file read selects pieces only while it is open.
- Each playback attempt (the first one, an audio switch, a retry or Play after a pause; seeking is not one) owns its HLS callbacks and autoplay results. Superseded attempts cannot update the replacement UI. Playback POSTs remain serialized while the page is playing, rather than cancelling them on every audio change and creating out-of-order server mutations.
- Each subtitle selection owns its request and delay. Switching tracks or leaving cancels both; aborts while reading the response body are handled too.
- The position is saved on `pagehide` with a `keepalive` request, so it survives leaving the page. The Start over offer ends with playback: a pause that releases it, a seek or leaving. See [watch history](progress.md).
- Countdown ownership is explicit: restarting, resuming playback, cancelling or leaving clears its timer and listener.
- A segment request waits while the server converts it; the browser leaving the request (hls.js aborts it on a seek) cancels only that wait, never the conversion.
- `POST /api/play/tab/:tab` closes a page activation even if the browser never received its session ID. A bounded, three-minute closed-tab fence rejects a late POST for that activation. A restored activation uses a new ID. The server also checks for a disconnected request before expensive probing/session creation.
- Known sessions are explicitly stopped on teardown. Server-side idle cleanup remains the fallback for browser crashes, dropped beacons or forced context disposal.

A cancelled HTTP consumer does not destroy a torrent/probe job shared with other consumers. Those jobs remain bounded by concurrency and discovery/checking/process deadlines. Raw/tar readers separately release their piece selection on cancellation.

Colocated timer/session tests and Chromium regressions cover leaving during probing, leaving before a playback result is known, restoration, countdown cleanup and stopped status polling. Synthetic page transition events exercise retained-document callbacks; real Back/Forward navigation is also covered, but browser BFCache eligibility itself is not guaranteed.

## Server shutdown

`createApp()` in `apps/server/src/app.ts` owns everything it starts, and `close()` releases it: it stops accepting connections, closes open ones (media streams, status polls, a search waiting on a silent indexer, a torrent still looking for peers) without waiting for them, kills every ffmpeg (resuming paused ones first) and deletes their output, and closes the torrent engine. `main.ts` calls it on SIGTERM or SIGINT, with a 10 s backstop. From the moment shutdown begins, `/health` answers 503, so Docker and proxies stop routing to a stopping server. Tests in `app.test.ts` and `main.test.ts` cover streams, a paused ffmpeg, a hanging search, a loading torrent and the signal path.

Logging and metrics follow the same ownership: the app closes its management listener, snapshot timers and runtime observers; the process flushes final lifecycle logs within the shutdown deadline. Shared torrent/probe jobs have independent log IDs and consumer links, so a disconnected consumer does not become a shared-job failure. See [logging and observability](logging.md).
