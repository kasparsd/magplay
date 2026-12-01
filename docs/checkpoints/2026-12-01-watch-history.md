# Watch history and resume

The behavior is described in [watch history](../progress.md). The design was chosen from [mocks](../research/resume-design/mocks.html) (options 1A, 2A, 3B, 4A, 5B and 6A), with a per-browser choice between shared and browser history.

Checked locally on macOS: `npm run typecheck`, `npm run lint`, `npm run build`, the unit tests of the apps and of every package except `webrtc-polyfill` (its test hangs locally, see the roadmap), and the full Playwright suite in Chromium. Home page, Undo, player offer, file list and Settings were looked at in screenshots at 1100 px and 375 px.

Not checked: Firefox, Safari and real devices; the “✓ Watched” and next-episode rows were checked by tests, not by eye; the Docker image was not built.
