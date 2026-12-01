# @magplay/client

## 0.2.0

### Minor

- The player has a new **Stats** panel with live download, conversion and buffer graphs. On wide screens it sits beside the video, also in fullscreen, and the **I** key toggles it. **Details** is now a section you expand to see the file's codecs and mode.
- Search now has its own row under the header, and buttons are easier to see. Search and title pages can be filtered by whether a release plays on your device, quality and size, and sorted; Explore takes several genres, years and qualities at once. Playback labels now reflect the device you are using and your conversion settings.

### Patch

- The player controls have a consistent icon set, **Stats** is a chart icon button, and its graphs appear straight away while data arrives.
- The panel shown while a video is loading is now a single card that lists download, conversion and browser as one timeline, with the suggested next step as a clear button. Its details open as a separate panel you can close, and Open in is no longer repeated there; use the one beside the title.
- Pausing keeps the video on screen and ready to resume at once. After a minute the download and conversion stop, and Play starts again from the same position.

## 0.1.0

### Minor

- magplay runs without ffmpeg. Next to `ghcr.io/kasparsd/magplay` (unchanged: with ffmpeg) there is now `ghcr.io/kasparsd/magplay-core`, which has no ffmpeg: MP4/WebM play directly, MKV and AC3/E-AC3/DTS audio are repackaged in the browser (new `browser-remux` mode, whole-file timeline, seeking and audio switching without the server), `.srt`/`.vtt` files in the torrent still work, and anything that needs converting opens in an external player. A browser that cannot repackage a file itself (no Media Source Extensions) gets that repackaging done in Node and plays the result as HLS. Files are probed in Node instead of ffprobe, so `FFPROBE_PATH` is gone and ffprobe is no longer needed anywhere. On the full image a missing or broken ffmpeg is now a status warning instead of a failed start, and the transcode settings are disabled while it is missing. Container names in Details and the probe API are now short ids (`mp4`, `matroska`, `webm`).
