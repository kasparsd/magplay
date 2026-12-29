# Player reconnect, 29 December 2026

The player used to stop with an error, or wait for ever, when the server restarted during playback. It now waits and carries on by itself; [lifecycle](../lifecycle.md) has the rules.

Each case stops the real server mid-film, moves to 2 s before the end of what the browser has buffered, and starts the server again on the same address and cache, either at once or after 12 s. Playback has to pass the old end of the buffer without a click.

| Playback | Browser | Result |
| --- | --- | --- |
| HLS through hls.js, also a growing playlist | Chromium | Resumes in a new session (`tests/e2e/reconnect.test.js`) |
| Native HLS | Playwright WebKit | Resumes in a new session (`tests/webkit/reconnect.test.js`) |
| Direct, 12 Mbit/s file | Chromium | Resumes 2 to 4 s after the server is back |
| Direct, 12 Mbit/s file | Playwright WebKit | Resumes about 9 s after; WebKit reports nothing, so the player waits out the 3 s first |
| Repackaged in the browser, 12 Mbit/s file | Chromium | Resumes within 4 s |

The 12 Mbit/s runs were made once with a temporary fixture, because the small fixtures are buffered whole and need no server. Not checked: the Safari app itself, iOS, and a restart of the NAS container.
