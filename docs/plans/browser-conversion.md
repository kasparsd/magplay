# Browser-side conversion

Status: phase 1 implemented; phases 2–5 open.

## Goal

Let the viewer's device do conversion work when it has more CPU than the server.
The page already converts AC-3, E-AC-3 and DTS audio to AAC and repackages MKV when the server has no ffmpeg (`browser-remux`).
Later phases widen what the browser can take over, using the same mode; they are one conditional row in [the roadmap](../roadmap.md).

## Phases

1. **Progressive enhancement, with an off switch.** Without ffmpeg the browser converts audio and repackages MKV by default (`browser-remux`), which keeps a small server light.
   A per-device toggle, "Convert on this device" (`playback.browserConvert`, default on), only turns it off: the page then sends `browserRemux: false` and the server's Node remux does the work.
   With ffmpeg on the server the toggle is disabled on the page; the server converts for every device.
   The player offers "Convert on the server" when the browser's conversion fails or is slow to start, and that turns the toggle off.
2. **More audio the browser can convert.** TrueHD and DTS-HD (needs a decoder; check Mediabunny extensions first), and 7.1 downmix without the resampler's 5 s delay.
3. **Measured choice.** Time the browser's conversion speed and turn the toggle off automatically on a slow device, as the connection test does for bandwidth.
4. **Video the browser can't decode.** Software decode in WASM into the hardware `VideoEncoder`.
   Needs a secure context (HTTPS or `localhost`); a LAN `http://` address has no WebCodecs.
5. **Helper device.** A strong tab converts segments for a weak one and uploads them to the shared HLS cache.

## Phase 1 decisions

- No wire or `decide()` change: the toggle only lowers the existing `browserRemux` capability flag.
- Default on, as before: the browser path is tested in CI (Chromium) and costs the server nothing, while the Node remux costs a small host CPU and memory. A brief opt-in default was tried and dropped. Firefox, Safari and real devices are untested, which is what the off switch and the server fallback are for.
- Per device (browser scope), because a laptop and a TV on one server differ.
- A first draft let a device opt in to browser conversion when ffmpeg is installed.
  It was dropped: the server's ffmpeg path handles subtitles and non-faststart MP4 correctly, and the browser path does not, so opting in only added fallback cases.

## Todos

- [x] Plan
- [x] Toggle in the schema, preference, and `browserRemux` capability
- [x] Docs: architecture, README, user interface, release note
- [x] "Convert on the server" action on the player when this browser's repackaging fails or is still preparing: it turns the toggle off and plays again through the Node remux
- [x] A failed browser repackage marks the convert step stopped
- [ ] Record browser-remux conversion speed on a real phone/TV/laptop against the server's Node remux (no numbers exist; phase 3 depends on them)
