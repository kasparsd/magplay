# Simpler playback waits

2026-11-29, macOS, Node 26, local ffmpeg, Chromium (devices emulated).

Reported from a phone: the wait showed 4 peers downloading, Prepare “Ready” and the player buffering, with a dotted bar that measured nothing. The viewer wants to know where the delay is.

## Decisions

- One verdict, one measurement, progress only for something that finishes, and a three-step chain. The four-stage flow, its inspector and Pin flow are gone; the [study](../research/player-wait-simplified/proposal.md) has the reasoning.
- A review of the mock found it claimed more than was measured. ffmpeg's `speed` averages in the time it is paused ahead of playback, so conversion speed is now computed over recent output. “Next 10 s downloaded” couldn't be known from file completeness, so the engine reports blocked reads by tag.
- The old diagnosis blamed the download for any incomplete file with under a second buffered, even with converted video ready ahead. It now needs a blocked read.

## Fixed layout

The first build left out steps that didn't exist, added a progress bar and caption only when measured, and hid the chain on small videos. Which parts were fine and which failed was hard to read, and lines moved as data arrived. The owner approved a [state mock](../research/player-wait-simplified/step-states.html) instead: three steps always present, five states with a sign and a colour, one row of bars that also carries progress, and one-line texts. To make two actions and Details fit a 320 px phone, “Choose another release” became “Other release” and the menu over the video is “Open in”, as under the player.

## Buttons over the video

They were taller than the page's own buttons on touch screens (44 px). They now use compact control tokens, and an invisible area above and below each keeps the touch target.

## Validation

`npm test` (354 passed), `npm run test:peers` (4), `npm run typecheck` and `npm run lint`. `npm run test:e2e` had 99 pass and one phone layout test fail because the test server took over 45 s to start; that test then passed three times in a row at every device size.

Browser tests check that no line of the panel moves or is cut short across a changing cause at 1100, 390 and 320 px.

Not checked: Safari, a real phone, and the wait report against a live swarm (it is covered by an engine test with a partly downloaded file; browser tests set the status response).
