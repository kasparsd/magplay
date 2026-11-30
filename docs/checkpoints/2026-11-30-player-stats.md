# Player Stats and Details

Date: 2026-11-30, macOS, Node 26.13.1, Chromium. The behaviour and the reasons are in [user interface](../user-interface.md#player-details-and-stats).

## Checked

- `npm run typecheck` and `npm run lint`: clean.
- `player-stats.test.js` covers the lanes for HLS and direct files, Stats beside the video and in fullscreen (the I key and the ⋯ menu), and the phone order: buttons, Stats, Details.
- Screenshots of a remux fixture at 1280 × 800 (also fullscreen), 920 × 700 in dark and 390 × 844. At 920 × 700 the panel is shorter than its content and scrolls.

## Follow-up the same day

- Toolbar icons redrawn as one outline set, Stats became an icon button, the line above Details went, and Stats draws empty charts before the first sample. Looked at in screenshots of the toolbar and of the empty panel.
- A paused video went blank: the held frame was a `data:` poster, which the page's `img-src 'self'` policy blocks (reproduced as a `securitypolicyviolation` in direct and remux playback). Instead of holding a copy of the frame, a pause now keeps the video loaded for a minute; `player-chrome.test.js` covers both modes with a fake clock. The video area still goes blank once the playback is released.

## Not checked

- Real phones, Safari and Firefox.
- A transcode that falls behind, and ffmpeg CPU, which only shows on Linux ([roadmap item 2](../roadmap.md#what-to-do-next)).
