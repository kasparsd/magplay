# Watch history and resume

magplay remembers where each video or audio file was left, which torrents to offer on the home page, and what has been watched, separately for each [user](users.md). The server keeps it in `<CACHE_DIR>/magplay.db`, so it follows the user to every device.

The torrent cache is shared: a torrent one user opened appears under the others' Recently opened, without its position. Volume, mute, speed, audio and subtitle language, Convert on this device and the connection test describe the device and stay in the browser.

## Resuming

- **Player.** A saved position resumes at once, 5 s before the saved point, with **Resumed at … · Start over** over the video for 10 s from when it plays. It asks nothing. The replayed seconds don't move the saved position back; seeking elsewhere does. Start over saves the beginning.
- **Continue with.** The video played last, when unfinished. After a finished episode, the next episode in the same torrent. After the last one, or a finished film, nothing. Other torrents are never guessed at.
- **Audio.** A track is resumed only in a file of 10 minutes or more; a shorter one starts from the beginning. Which track to continue with is remembered at any length and goes from track to track in the album's order, so an audiobook in short chapters keeps its place to the chapter.
- **Torrent page.** The main button says what it will play (“Resume S01E03 at 14:02”, “Play S01E04”). Each file says “✓ Watched” or the time left; the bar under a file stays the server download.
- Progress below five seconds isn't resumed.
- An ended file, or a position within the smaller of 30 s and 5% of the known end, counts as watched. magplay doesn't detect where credits start.

Every playback mode uses the file's own timeline, so the saved position is `video.currentTime`. A file without a keyframe index plays from the start and jumps to the resume position once conversion reaches it; nothing is saved until it has.

## Saving

The player saves every 10 s while playing, and immediately on playing, seek completion, pause, page exit and media end. It saves only when the media can report a valid position, so a pending replacement stream can't overwrite history with zero, and not at all when the history couldn't be read. The duration comes from the probe, not the HLS playlist, which grows for files without a keyframe index. For audio it is the browser's, because a file's headers can leave it out. A failed save never interrupts playback.

## Clearing

Everything happens at once and offers **Undo**.

| Level | Where | Effect |
| --- | --- | --- |
| One video | File menu → **Mark as not watched** (**not played** for audio) | Forgets its position |
| One torrent | ✕ on a home page row | Removes the row until the torrent is used again; keeps positions |
| One torrent | Torrent → More → **Forget all playback positions** | Forgets its positions |
| One list | **Clear all** on Continue or Recently opened | Removes the list's torrents (older ones beyond the rows shown too) until used again; keeps positions |
| Everything | Settings → Users → **Clear watch history** | Forgets the user's positions, plays and watched marks |

Removal records the torrent's own last use, so it is relisted when used later and no clocks are compared. Clearing keeps downloaded files.

## Storage and limits

- The rules for the home page lists are in `packages/api-contract/src/progress.ts`; `apps/server/src/services/history.ts` reads and writes the [tables](users.md#what-is-stored).
- Audio belongs to no film. A played file that isn't one of its torrent's videos is recorded as such, so finishing a soundtrack song doesn't mark the film it came with as watched, and the tracks of an album don't share one state.
- The home page lists are chosen from the 200 most recently used cached torrents, 20 rows each.
- A position is written as it arrives. SQLite runs in WAL mode with `synchronous = NORMAL`, which spares flash storage and can lose the last few seconds in a power cut.
- The server sets timestamps from its own clock and keeps each user's last 20 undos until it restarts.
- Two people watching the same video as one user overwrite each other; the last save wins.
- A page opened just after leaving the player may read a position a few seconds old, and a player still playing saves again after its position was forgotten.
