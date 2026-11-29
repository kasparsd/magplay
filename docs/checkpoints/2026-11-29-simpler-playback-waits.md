# Simpler playback waits

2026-11-29, macOS, Node 26, local ffmpeg, Chromium (devices emulated).

Reported from a phone: the wait showed 4 peers downloading, Prepare “Ready” and the player buffering, with a dotted bar that measured nothing. The viewer wants to know where the delay is.

## Decisions

- One verdict, one measurement, progress only for something that finishes, and a three-step chain. The four-stage flow, its inspector and Pin flow are gone; the [study](../research/player-wait-simplified/proposal.md) has the reasoning.
- A review of the mock found it claimed more than was measured. ffmpeg's `speed` averages in the time it is paused ahead of playback, so conversion speed is now computed over recent output. “Next 10 s downloaded” couldn't be known from file completeness, so the engine reports blocked reads by tag.
- The old diagnosis blamed the download for any incomplete file with under a second buffered, even with converted video ready ahead. It now needs a blocked read.

## Buttons over the video

They were taller than the page's own buttons on touch screens (44 px). They now use compact control tokens, and an invisible area above and below each keeps the touch target.

## Validation

`npm run test:e2e` (99 passed), `npm test` (353), `npm run test:peers` (4), `npm run typecheck` and `npm run lint`, on top of main.

Not checked: Safari, a real phone, and the wait report against a live swarm (it is covered by an engine test with a partly downloaded file; browser tests set the status response).
