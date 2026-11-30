# Playback wait as a timeline card

Date: 2026-11-30, macOS, Node 26.13.1, Chromium. The behaviour is in [user interface](../user-interface.md#playback-wait-explanations).

## Checked

- `npm run typecheck`, `npm run lint`, unit tests (except `packages/webrtc-polyfill`) and `npx playwright test`. The wait tests hold the layout still across causes at 1100, 390 and 320 px, and keep actions tappable on touch phones.
- Screenshots at 1280 × 800, 390 × 844 and 320 × 640. On the phone sizes the stage is short, so the timeline shows as three columns.

## Review fixes, same day

A review found actions pushed out of view on phones and by the Details disclosure, a button row that wrapped (and failed the layout test with Linux fonts in CI), a faint focus ring, a missing sign under reduced motion and forced colours, a spinner on blocked autoplay, an empty card in a wait’s first second, cut error reasons and an odd reading order. All were fixed; Details became a closable panel and **Open in** left the overlay. New tests hold two actions and Details on one row at 1100, 844, 390 and 320 px.

## Not checked

- Real phones, Safari and Firefox.
