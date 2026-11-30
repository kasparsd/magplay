# Header, buttons and release filtering

Date: 2026-11-30, macOS, Node 26.13.1, Chromium. The behaviour is described in [user interface](../user-interface.md#filtering-release-lists).

## What the review found before the change

- At 375 px the results page squeezed the search input to about 30 px beside the logo, Explore, Search, status and Settings.
- Button fill and border were nearly the same colour, so buttons read as flat grey blocks or outlines, and selected looked like pressed.
- Explore used four control styles for one job and took most of a phone screen before the first title.
- Search could only be narrowed by category. A "sintel" search returned 23 results, 13 of them with no playback estimate.

## Decisions with the owner

Mocked first in [this artifact](https://claude.ai/artifact/L7Zu6tZFMTDEfV299o1iqk) (sample data) and reviewed independently before the build. Buttons are flat and restrained, with no shadows. Always-visible filter pills took too much height, and a one-click playability toggle was inconsistent, so every filter is a dropdown listing all its options. 8 px corners were chosen over full pills and a joined bar. The estimate filter is called “Playable”.

## Checked

- `npm run typecheck` and `npm run lint`: clean.
- Unit tests, all except `packages/webrtc-polyfill`: 374 pass.
- `npx playwright test`: 110 pass.
- Screenshots of Search (with an open dialog and set filters), Explore, Title, home, Torrent, Player and Settings at desktop and 390 px widths in light and dark, and the Player at 812 × 375, where the page scrolls the video to the top.
- The layout e2e's small landscape case moved from 812 × 375 to 568 × 320, because the stage at 812 × 375 is now wider than 600 px.

## Not checked

- That two genres widen the results. A running BitMagnet accepted `logic: or`, and one genre returned the same 63 titles with it (37 s) and without it (111 s, possibly a colder cache). The two-genre query timed out after 280 s.
- Real phones, Safari and Firefox.
- `packages/webrtc-polyfill/index.test.js` hangs when run locally, also on its own. This change doesn't touch the package; the cause wasn't investigated.
- The README screenshots still show the earlier header and buttons.
