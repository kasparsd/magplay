# Browser-side conversion

Status: phase 1 implemented; phases 2–5 open.

## Goal

Let the viewer's device do conversion work when it has more CPU than the server.
The page already converts AC-3, E-AC-3 and DTS audio to AAC and repackages MKV when the server has no ffmpeg (`browser-remux`).
Later phases widen what the browser can take over, using the same mode; they are one conditional row in [the roadmap](../roadmap.md).

## Phases

1. **A way out, no setting.** Without ffmpeg the browser converts audio and repackages MKV by default (`browser-remux`), as it did before this plan.
   The player now offers "Convert on the server" when the browser's conversion fails or is slow to start; it makes that page use the Node remux until it is reloaded.
   A failed repackage shows the Convert step as stopped.
2. **More audio the browser can convert.** TrueHD and DTS-HD (needs a decoder; check Mediabunny extensions first), and 7.1 downmix without the resampler's 5 s delay.
3. **Measured choice.** Time the browser's conversion speed and send `browserRemux: false` automatically on a slow device, as the connection test does for bandwidth.
4. **Video the browser can't decode.** Software decode in WASM into the hardware `VideoEncoder`.
   Needs a secure context (HTTPS or `localhost`); a LAN `http://` address has no WebCodecs.
5. **Helper device.** A strong tab converts segments for a weak one and uploads them to the shared HLS cache.

## Phase 1 decisions

- No wire or `decide()` change: the action only sets the existing `browserRemux` capability flag to false for the page.
- No setting. A per-device switch (`playback.browserConvert`) was built and then removed: with the browser path tested in CI and costing the server nothing, a switch was one more thing to explain and nothing to configure on a server that has ffmpeg. The fallback is per page, not remembered; a device that always fails pays one failed attempt per visit. If that proves common, remember it per device or choose from a measured speed (phase 3).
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
