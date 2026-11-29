# Player controls during waits, Pause as a stop, and device layouts

2026-11-29, macOS, Node 26, local ffmpeg, Chromium (devices emulated).

Reported from a phone: the playback status covered the controls and made the video area much taller. Pause did not stop the download or the conversion.

## Changed

- The status ends above the controls, never resizes the stage, and drops detail as the stage shrinks.
- Pause releases the session, browser requests and unanswered requests; see [lifecycle](../lifecycle.md).
- Device coverage is one layout test across five screen sizes, not a second run of the whole suite: width doesn't change behaviour, and the duplicate run took 20 minutes against about 4 for one run.
- Layout checks assert geometry rather than compare images, which would differ with video frames, live numbers and system fonts.

## Found by the phone layouts

- The encoder choice on Settings was wider than a phone, which widened the page and pushed the save bar off screen.
- At 320 px with two audio tracks, the Fullscreen button left the video.

## Validation

`npm run test:e2e` (100 passed), `npm test` (350), `npm run test:peers` (4), `npm run typecheck`, `npm run lint`. After a last style change to the wait panel's footer, the playback-wait and layout files were rerun (23 passed).

Not checked: Safari, a real phone, and that a missing-piece download halts on Pause in a live swarm (it follows from the file reader closing).
