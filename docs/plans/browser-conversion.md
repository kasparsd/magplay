# Browser-side conversion

Status: phase 1 implemented; phases 2–5 open.

## Goal

Let the viewer's device do conversion work when it has more CPU than the server.
Today the page already converts AC-3, E-AC-3 and DTS audio to AAC and repackages MKV, but only as a fallback on servers without ffmpeg (`browser-remux`).
Phase 1 makes it a choice, per device, on servers that do have ffmpeg.
Later phases add work the browser can take over, using the same choice.

## Phases

1. **Choose where audio conversion runs.** A per-device setting, "Convert audio on" (`playback.convertIn`: `server` or `browser`, default `server`).
   With `browser`, `decide()` picks `browser-remux` for files whose video plays as it is, even when ffmpeg is installed.
2. **More audio the browser can convert.** TrueHD and DTS-HD (needs a decoder; check Mediabunny extensions first), and 7.1 downmix without the resampler's 5 s delay.
3. **Measured choice.** Time the browser's conversion speed and offer `browser` automatically, as the connection test does for bandwidth.
4. **Video the browser can't decode.** Software decode in WASM into the hardware `VideoEncoder`.
   Needs a secure context (HTTPS or `localhost`); a LAN `http://` address has no WebCodecs.
5. **Helper device.** A strong tab converts segments for a weak one and uploads them to the shared HLS cache.

## Phase 1 decisions

- The choice is per device (browser scope), not a server setting: a laptop and a TV on the same server differ.
- The wire carries it as `preferBrowserRemux` on `POST /api/play`; `browserRemux` stays "this page can".
- Embedded subtitles keep the server remux: browser remux has no session to extract them in, so a file with embedded subtitle tracks is never moved to the browser.
- Unplayable video and non-repackable containers are unchanged; the server still converts them.
- The server's non-faststart MP4 remux is unchanged: the browser's demuxer needs the same index.

## Todos

- [x] Plan
- [x] Setting, request field, `decide()` change and tests
- [x] Client sends the preference; settings page shows it (the schema drives the page)
- [x] Docs: architecture, README, release note
