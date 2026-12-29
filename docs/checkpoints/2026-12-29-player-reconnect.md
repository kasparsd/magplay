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

## Later that day: the native HLS test timed out in CI

The long outage timed out once after 90 s ([run 52564300785](https://github.com/kasparsd/magplay/actions/runs/52564300785), attempt 1). The player was right and the test wrong. The trace shows segments fetched up to 408 s, but `video.buffered` still ended near 316 s when the test read it, so the test moved to 314 s instead of 406 s. The server answered again 14 s later, and the player went on through what it had, as it should; the test ended at 398 s, some 7 s before the player would have asked for a new session. Measured locally right after a stop, `buffered` was 4 to 116 s short and caught up within 1.8 s.

The committed tests now hold back every segment from a chosen time on, so the end of the buffer is known, and wait for the player to say it is reconnecting instead of for 12 s. They also check that the new session starts within 4 s of that end. The 12 Mbit/s runs above used the first method.

Results with the new tests on an Apple Silicon Mac:

| Run | Passed |
| --- | --- |
| WebKit, idle | 20 of 20 |
| Chromium, idle and with every core busy | 40 of 40 |
| WebKit, every core busy, first version | 18 of 20 |
| WebKit, four at a time with every core busy, final version | 60 of 60 |

One of the two failures was the late `buffered` again: the player took the buffer for nearly empty and replaced the stream at once, some 9 s early. That interrupts playback sooner than needed but loses nothing, and the test now waits for `buffered` to catch up before it stops the server. The other is unexplained: playback did not visibly move within 15 s, before the server was stopped. It did not come back in 380 more openings under load, half of them with segments held back. The assertion now says whether the clock or the picture stood still.

### The new test then found a fault in the player

Its first CI run failed ([run 52618769573](https://github.com/kasparsd/magplay/actions/runs/52618769573)): the playhead stood at 311.998 s for the last 18 s with the server gone, and the player never said so. WebKit had fired `waiting`, then `playing` again, and then stopped without another event, so the player still believed it was playing. After a network drop that leaves the session alive, it would not have replaced the stream either.

The player now also watches the playhead: a second without movement while it should play is a wait, and movement ends it. The fault did not appear locally before the fix, so the evidence is the CI trace and a unit test with the same events. After the fix, the WebKit reconnect tests passed 12 of 12 and the whole Chromium suite 133 of 133 on the Mac.
