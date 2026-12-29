# Safari and files with chapters

Reported: on the real server (0.9.1 `edge` image, ffmpeg 9.1), Safari stayed at “Loading into the browser · 0 s ready” with 98 s converted, for a 1080p 10-bit HEVC MKV with DTS audio.

## Cause

The server log showed nothing wrong: each session published its first segment within about 2 s. The init segment held three tracks, the third a `text` track with the file's chapters, which ffmpeg's MP4 muxer adds by itself. The first 45 s of the same file, made with the server's arguments on ffmpeg from Homebrew and served as a VOD playlist, on macOS 27.3:

| Output | AVPlayer | System WebKit (`WKWebView`) |
| --- | --- | --- |
| As before, 3 tracks | failed, CoreMedia error -12862, nothing buffered | `error` after 144 ms: code 3, “Media failed to decode” |
| With `-map_chapters -1`, 2 tracks | played, 45 s buffered | `playing` after 282 ms, at 11.7 s after 12 s |

The live session on the server failed in AVPlayer with the same -12862.

The page hid it: it ignored the video element's `error` event in every HLS mode, because hls.js reports its own failures, so native HLS had no way to report one. It now shows “This browser rejected the stream” with the browser's reason.

## Not verified

Safari itself against a server running the fix, seeking in native HLS, and iOS.
