# Modern web platform pass

Applied the relevant guides from [GoogleChrome/modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance)
(skill version 2026_11_16). Behavior is in [the user interface doc](../user-interface.md) and
[HTTP caching](../http-caching.md#security-headers).

Done: security headers and CSP, Speculation Rules prefetch, `rem` type with
`text-scale`, `theme-color`, `accent-color`, `text-wrap: balance` on headings, `content-visibility` on release rows, a
native `<dialog>` for the shortcuts sheet, and the `legacy-scan` findings (`toSorted`, error `cause`).

Not done, on purpose: cross-document view transitions (tried: Chromium logged "Transition was aborted because of invalid state" and the browser tests failed on pages that navigate again while one runs); the native `<input switch>` (Safari-only, needs a polyfill, the current switch works everywhere);
popover menus (the `<details>` menus are tied to the player's fullscreen and wait panel layout); a web manifest
(installing needs HTTPS, and magplay is usually served over plain LAN HTTP); `:user-invalid` (settings validate on save
and show inline errors, not native constraint validation).

Checked: `npm run typecheck`, `npm run lint`, `npm test` (358 pass; `packages/webrtc-polyfill` is cancelled with and
without this change on Node 22) and the browser tests with the preinstalled Chromium (the full suite: 102 of 104 pass).
The two failures also fail without this change here: `settings.test.js:21` (no ffmpeg in this container, so its check
stays unknown) and `player-chrome.test.js:6` (fails on its own when autoplay with sound is blocked, passes after
other tests). Two findings came out of the run: `Referrer-Policy: no-referrer` broke the back links, which read
`document.referrer`, so the policy is `same-origin`; and the CSP blocks an injected `<style>`, so the player-wait test
adds its CSS as a constructed stylesheet.
