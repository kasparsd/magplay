# Search box text follows the configured sources

The behavior is described in [the user interface doc](../user-interface.md). Checked locally: `npm run typecheck`, `npm run lint`, the unit tests outside `packages/webrtc-polyfill` (346 passed), and the `pages`, `magnet-search` and `settings` browser tests (22 passed). The full `npm test` run stalled for over six minutes in `packages/webrtc-polyfill/index.test.js`, which this change doesn't touch, and was stopped.
