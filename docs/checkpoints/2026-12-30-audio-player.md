# Audio player

Validated on 2026-12-30 on macOS with Node 26.15.1 and ffmpeg 9.1, on the working tree of `worktree-audio-player` from `main` at b6c1542. How it works is in [user interface](../user-interface.md#albums-and-audiobooks), [architecture](../architecture.md#probe-and-playback-modes), [watch history](../progress.md) and the [API](../api.md).

## Checks

| Check | Result |
| --- | --- |
| Unit tests | 648 passed |
| Chromium | 151 passed in one full run; the audio and player layout specs then passed again (15) after a style fix and one more test |
| WebKit | 7 passed, including an album going on to its next track by itself |
| `npm run typecheck`, `npm run lint` | clean |

The fixtures are generated: an album of MP3, FLAC, M4A, Opus and ALAC tracks in two disc folders, a 15-minute M4B without a cover, and a concert video with a bonus track. `npm run test:server` serves them for trying things by hand.

## Durations

Seconds. Mediabunny alone against ffmpeg's decoded length:

| File | ffmpeg | Before | Now |
| --- | --- | --- | --- |
| MP3, one bitrate, no header | 4.075 | 4.075 | 4.075 |
| MP3, varying bitrate, no header | 8.07 | 1.28 | null |
| MP3, varying bitrate, Xing header | 8.02 | 8.05 | 8.05 |
| Ogg Opus, Ogg Vorbis | 4 | null | 4 |
| Raw AAC (ADTS) | 4.09 | null | null |
| M4A, M4B | 4 | 4.04 | 4.04 |
| FLAC, WAV | 4 | 4 | 4 |

## A fault found on the way

Jellyfin's state of a film counted every file played from its torrent. With a film left at 600 s, finishing a 180 s bonus track from the same torrent marked the film as watched and reset its position to 0. Files that are no film are now recorded as such and left out; the same steps leave the film at 600 s, unwatched.

## Not checked

- A real phone: the lock screen, media keys and the next track with the screen locked ([roadmap](../roadmap.md#what-to-do-next) item 1).
- A real Jellyfin app; the music library was checked over HTTP only (item 22).
- A real screen reader, and a slow public torrent.

## Screenshots

![An album on desktop](2026-12-30-audio-player/album-desktop.png)

![An album on a phone](2026-12-30-audio-player/album-phone.png)
