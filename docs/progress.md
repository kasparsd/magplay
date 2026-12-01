# Watch history and resume

magplay remembers where each video was left, which torrents to offer on the home page, and what has been watched. There are no accounts or profiles.

## Which history a browser uses

Settings → Playback → **Share watch history** is stored in each browser and is on by default. It picks the one history that browser uses. The two are never merged, and neither stands in for the other.

| | On (shared) | Off |
| --- | --- | --- |
| Where positions are kept | The server, `<CACHE_DIR>/state.json` | This browser, `localStorage` |
| Continue watching, ✕, Clear all, Undo | For every sharing device | For this browser only |
| Clear watch history | Clears the shared history | Clears this browser's history |
| History can't be reached or written | Playback works; nothing is saved | Playback works; nothing is saved |

- Switching copies nothing either way. The history left behind is kept and returns on switching back.
- A page already open keeps the history it started with until it is reloaded.
- Turning sharing off is not private viewing: the torrent cache is shared, so a torrent opened there still appears under other devices' Recently opened, without its position.
- Merging by newest timestamp was rejected: cleared entries would come back from other copies without deletion records, device clocks differ, and a browser's own viewing would be uploaded.

Everything else a browser remembers (volume, mute, speed, audio and subtitle language, Convert on this device, the connection test) describes the device or viewer and stays in the browser. Language is the one candidate for sharing later.

## Resuming

- **Player.** A saved position resumes at once, 5 s before the saved point, with **Resumed at … · Start over** over the video for 10 s from when it plays. It asks nothing. The replayed seconds don't move the saved position back; seeking elsewhere does. Start over saves the beginning.
- **Continue with.** The video played last, when unfinished. After a finished episode, the next episode in the same torrent. After the last one, or a finished film, nothing. Other torrents are never guessed at.
- **Torrent page.** The main button says what it will play (“Resume S01E03 at 14:02”, “Play S01E04”). Each file says “✓ Watched” or the time left; the bar under a file stays the server download.
- Progress below five seconds isn't resumed.
- An ended file, or a position within the smaller of 30 s and 5% of the known end, counts as watched. magplay doesn't detect where credits start.

Every playback mode uses the file's own timeline, so the saved position is `video.currentTime`. A file without a keyframe index plays from the start and jumps to the resume position once conversion reaches it; nothing is saved until it has.

## Saving

The player saves every 10 s while playing, and immediately on playing, seek completion, pause, page exit and media end. It saves only when the media can report a valid position, so a pending replacement stream can't overwrite history with zero, and not at all when the history couldn't be read. The duration comes from the probe, not the HLS playlist, which grows for files without a keyframe index. A failed save never interrupts playback.

## Clearing

Everything happens at once and offers **Undo**.

| Level | Where | Effect |
| --- | --- | --- |
| One video | File menu → **Mark as not watched** | Forgets its position |
| One torrent | ✕ on a home page row | Removes the row until the torrent is used again; keeps positions |
| One torrent | Torrent → More → **Forget all playback positions** | Forgets its positions |
| One list | **Clear all** on Continue watching or Recently opened | Removes the list's torrents (older ones beyond the rows shown too) until used again; keeps positions |
| Everything | Settings → Playback → **Clear watch history** | Forgets every position |

Removal records the torrent's own last use, so it is relisted when used later and no clocks are compared. Clearing keeps downloaded files.

## Storage and limits

- Both histories have one shape, `{ torrents: { [infoHash]: { removed?, files: { [idx]: { position, duration, completed, at } } } } }`, and one set of rules in `packages/api-contract/src/progress.ts`, used by the server and the pages.
- At most 2000 torrents and 1000 files per torrent; the least recently changed are dropped.
- The home page lists are chosen from the 200 most recently used cached torrents, 20 rows each.
- The server file is outside the torrent folders, so eviction and cache clearing keep it. A JSON file was chosen over SQLite (no queries over a long history, one writer), files in torrent folders (eviction deletes them) and an external database (a second service). Position saves are written at most every 10 s, to limit flash wear, and on shutdown; clearing writes at once. A missing file is empty; an unreadable or invalid one is logged and treated as empty.
- The server sets shared timestamps from its own clock and keeps the last 20 undos until it restarts.
- Two people watching the same video on one history overwrite each other; the last save wins.
- A page opened just after leaving the player may read a position a few seconds old, and a player still playing saves again after its position was forgotten.
- Anyone who can reach the server can read, change and clear the shared history, as with everything else without a login.

Code: `apps/server/src/services/history.ts` (shared), `apps/client/src/lib/history.ts` (the two backends). Unit tests are beside them; browser tests cover resume on a second browser, Start over, HLS timestamps, completion, clearing with Undo, sharing off and blocked storage.
