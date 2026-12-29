# ffmpeg arguments, one at a time

Each argument in `ffmpegArgs()` was removed in turn, for a remux and a transcode, on ffmpeg 9.1 (Homebrew; the image's version) and 6.1.1 (Ubuntu 24.04, as in CI). Sources: 20 s of H.264 at 24, 23.976 and 25 fps (open GOP), 10-bit HEVC, and MPEG-TS, with AC-3 or AAC, chapters and a title. Each case joined a run from the start with a restarted run at 12 s, and compared frame times, the offset between a flash and a tone, and the two init segments. The joined playlists were played in macOS 27.3's WebKit, or in AVPlayer when the screen was locked (WebKit then doesn't play).

## Removed

| Argument | Without it |
| --- | --- |
| `-hide_banner`, `-nostdin` | Byte-identical. The log level already hides the banner, and stdin is `/dev/null` |
| `-copytb 1` | Byte-identical on both versions, also on the sources from [the earlier checkpoint](2026-10-19-hls-segment-timing.md) that needed it and on 12 MB from two places in a real HEVC file. That problem was in the segment muxer, which is no longer used |
| `-sc_threshold 0` | Byte-identical |
| `-keyint_min 48` | One byte differs (the encoder's settings in the stream) |
| `-g 48` | Now `-g 250`: same boundaries, 5 keyframes instead of 10–15 in 20 s, 5–15% smaller. Without any `-g`, VideoToolbox wrote 40–45 |
| `format=yuv420p` for NVENC | Repeats `-pix_fmt`; not run on that hardware |

## Kept

| Argument | Without it |
| --- | --- |
| `-map_chapters -1` | Third track; WebKit: “Media failed to decode” |
| `default_base_moof` | WebKit stops after 1–6 frames |
| `frag_discont`, `-avoid_negative_ts disabled` | A restarted run's times start at 0 instead of its place in the file |
| `-use_editlist 0` | Remuxed video 83 ms late |
| `-force_key_frames` | No keyframe on the boundary at 25 fps |
| `-noaccurate_seek` | Converted audio starts 87 ms after a boundary that follows another keyframe closely |
| `-pix_fmt yuv420p` (libx264) | A 10-bit source stays 10-bit H.264, which browsers don't play |
| `-tag:v hvc1` | No failure here; kept because Apple's HLS rules require it |

## Changed

- `-map_metadata -1` added: the source's title was in every init segment.
- `empty_moov` → `delay_moov`, with `-bsf:a aac_adtstoasc` for copied AAC. AAC from MPEG-TS failed to mux. The filter alone let ffmpeg finish, but the init segment was written before it and had no AAC configuration, and AVPlayer refused it (-12848). `delay_moov` alone still fails to mux. For other sources the filter changes nothing.
- `-forced-idr 1` (NVENC) and `-forced_idr 1` (QSV) added. Both default to off in ffmpeg's source, which makes a forced keyframe one a player can't start from. **Not run on that hardware.**

## Found by the WebKit suite

A seek while transcoding could hang on any browser, with ffmpeg restarting about once a second. A restarted transcode begins with the first frame after its boundary, 42 ms later in the fixture, but the session accepted at most 20 ms and dropped the segment. What a transcode covers now follows from where it was sent.

## Transcoded output

libx264 (both versions) and VideoToolbox (9.1) played in AVPlayer across the join at the source's frame rate, with no gap longer than one frame.

## Not verified

NVENC, QSV and VAAPI on real hardware, the Safari app itself, and iOS.
