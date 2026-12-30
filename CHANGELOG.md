# magplay

## 0.11.0

### Minor

- Plays music and audiobooks: albums and audiobooks play track by track on their own page, with covers and tags from the torrent, media keys and lock-screen controls, and resume for files of 10 minutes or more. MP3, AAC, M4A, M4B, FLAC and WAV play in every browser; Ogg, Opus and Apple Lossless depend on the browser. Continue watching on the home page is now called Continue. Playing a bonus track no longer marks the film it came with as watched in Jellyfin apps.
- `magdex` 0.2.0, `magdex-server` 0.2.0: `magdex-server` has commands: `fill` finds torrents about ten times faster than serving does, on a computer with a connection to spare, and `merge` adds one index to another, such as the one on a NAS. Without a command it still serves. In its image, Node's memory flags are now in `NODE_OPTIONS`, so a container that sets that variable must include them.
- Jellyfin apps get a Music library: cached albums and audiobooks with their tracks and covers, music search, playback of the files as they are, and positions, favorites and played marks per track.

### Patch

- The built-in index finds new torrents several times faster, asking other people's nodes fewer questions for each one. It also opens one connection at a time to each address, with a short rest between, and gives up on those that don't answer after 2 seconds instead of 4.
- The built-in index saves new torrents once a minute instead of every 5 seconds, which writes about a third less to the disk. **Save interval** in Settings, or `MAGDEX_SAVE_INTERVAL_S`, changes it; for magdex-server it is `SAVE_INTERVAL_S`.
- The built-in index keeps seeder counts fresher: torrents it already has are counted again when other nodes list them and their count is over 30 days old, starting with those that seemed to have no seeders. Debug shows how many were seen, recounted and found to have seeders again.

## 0.10.0

### Minor

- `magdex-server` 0.1.0: The torrent index is also published as its own image, `ghcr.io/kasparsd/magdex-server`, with a Torznab API for Sonarr, Radarr, Prowlarr or a separate magplay.
- Users: each person has their own watch history, chosen from the menu under the face at the top right, with their name, avatar and history in Settings → Users. There are no passwords. History saved in a browser with Share watch history off is no longer used, and that setting is gone.
- `magdex` 0.1.0, `magdex-server` 0.1.0: The built-in index and magdex-server also find torrents by the names of the video, music and book files inside them, and `S01` finds single episodes. BitMagnet's file names can be imported too. An `index.db` from an earlier build cannot be opened: delete it to start again, or import it again.
- Explore works without BitMagnet. With the built-in index on, the server downloads IMDb's lists of films and series every month (about 800 MB, for personal, non-commercial use) and matches torrents to them itself, so Explore shows titles, years, genres and ratings, but no descriptions. The first matching of a large index takes a while; the status menu shows how far it is. In Settings → Sources you can turn this off, or download the lists every week or every 3 months instead. While the built-in index doesn't fill Explore, it uses BitMagnet as before.
- Settings → Debug shows how much processor and memory magplay uses and how fast the built-in index is finding torrents. The status menu warns when magplay stays busy for ten minutes with nothing playing.
- magplay can find torrents by itself: turn on the built-in index in Settings, from the prompt shown while no search source is set up, or with `MAGDEX_ENABLED=true`. It is off by default, starts empty and takes days to fill.

### Patch

- `magdex` 0.1.0: New videos named with a one-digit season, such as S1, are listed as series instead of films.
- The home page shows ten items in each list, with a Show more button for the rest.
- The player says it is reconnecting when Safari stops at the end of what it had loaded, instead of showing a frozen picture, and carries on once the server is back.
- The Docker images use less memory: about 7 MB less for an idle server.
- Settings lists where Explore gets its films and series, the built-in index first and then BitMagnet, and shows which one is in use. BitMagnet's address has a Test button.
- Jellyfin apps can play favorites and resume items after a restart when the torrent is known, and seeking no longer looks the torrent up again for each request.
- Right after the server starts, the status menu shows finished checks within a second or two instead of up to 30 seconds later.
- Experimental: Jellyfin apps can connect to magplay to search and play directly, resume (episodes of a season pack included), and mark favorites and watched. Sign in with a user's name and any password. No conversion yet. Set `JELLYFIN_ENABLED=false` to turn it off.
- Settings and watch history are now saved in one database, `magplay.db`.
- Playback carries on by itself after the server restarts or the connection drops, from where it was, instead of stopping with an error.
- The Docker images no longer keep the processor busy while idle on hosts with plenty of memory. If you set `NODE_OPTIONS` yourself, add `--max-semi-space-size=1` to it.
- Settings shows one built-in index switch with the current value when it is changed in another tab, and its controls stay locked until a save has finished.
- A torrent whose saved metadata was cut short by a crash loads again instead of failing.
- Settings → Debug and the player's performance graph count the processor cores a container may use, not all the host has.
- In Settings, numbers and buttons stay beside their labels on narrower screens, and dropdown arrows have room around them.
- When Explore has nothing to browse yet, its notice now has a Configure button that opens the settings for it.
- `magdex` 0.1.0: Turning films and series off just as their titles start to load, or closing the index then, stops the download instead of finishing it first.
- Search merges the same torrent from sources that write its hash in base32 and in hex. A failed Explore request no longer discards a newer answer.
- TORZNAB_NAME is no longer documented. It already had no effect: sources are shown by their host name.
- Fix seeking while video is being converted, which could wait forever, and play MPEG-TS files with AAC audio. Converted streams no longer carry the file's title, and transcoded video is a little smaller.
- Explore finds BitMagnet by asking each Torznab source, so magdex at the same path is no longer mistaken for it.
- Files with chapters play in Safari, which used to load forever. When a browser rejects the converted stream the player now says so, and Stats marks each stall in the stage that caused it: download, conversion or browser.

## 0.9.2

### Patch

- Keep a video larger than the cache limit after watching, show an error instead of hanging when a torrent fails, try harder to fetch the pieces about to play, and log when playback waits for data
- Read much less from disk while uploading to other peers
- Update the media library and ffmpeg (now 9.1) for better audio sync, faster seeking and safer handling of broken files

## 0.9.1

### Patch

- Reopen a cached torrent without rechecking all of its data, which could take many minutes and slow playback, and stop treating a partly downloaded one as complete
- On phones and tablets, tapping a field no longer zooms the page on iOS, double taps don't zoom, small controls are easier to tap, and holding a button no longer selects its text.
- The Docker Compose examples now send smaller network packets, so watching over WireGuard works without changing its settings when the browser connects straight to magplay. To get this in an existing setup, copy the `sysctls` and `networks` lines from the README's quick start. Behind a reverse proxy, set `MTU = 1280` on the WireGuard connection instead.
- magplay now also connects to peers over uTP, so it can reach peers that don't accept TCP. Publish both TCP and UDP for the torrent port, as the Compose examples already do.
- Pages load less data: scripts and styles are now sent compressed, which makes the audio conversion downloads about 75% smaller.
- Stop the server log filling with MaxListenersExceededWarning messages during playback
- Videos the server repackages start sooner on a slow connection, such as a phone on mobile data over WireGuard: less has to load before the first frame, and resuming in Safari no longer loads the beginning first. When the connection is slower than the video needs, the player says so and shows both speeds.

## 0.9.0

### Minor

- Playback positions are now shared by every device: a video resumes at once where it was left, with Start over, and the home page has a Continue watching list. Positions and both home page lists can be cleared one at a time or all at once, with Undo. Turn off Settings → Playback → Share watch history to keep a browser's history to itself. Positions saved in a browser before this release are not carried over.

### Patch

- Switches and segmented choices in Settings are easier to read: an off switch has a visible outline, the chosen option is solid blue, and locked controls turn grey instead of fading. Screen readers now hear each setting's explanation.

## 0.8.0

### Minor

- `@magplay/client` 0.2.0: The player has a new **Stats** panel with live download, conversion and buffer graphs. On wide screens it sits beside the video, also in fullscreen, and the **I** key toggles it. **Details** is now a section you expand to see the file's codecs and mode.
- The search box accepts a torrent's info hash on its own, as well as a magnet link.
- `@magplay/api-contract` 0.3.0, `@magplay/client` 0.2.0, `@magplay/indexers` 0.1.0, `@magplay/release-info` 0.1.0, `@magplay/torrent-engine` 0.1.0: Search now has its own row under the header, and buttons are easier to see. Search and title pages can be filtered by whether a release plays on your device, quality and size, and sorted; Explore takes several genres, years and qualities at once. Playback labels now reflect the device you are using and your conversion settings.

### Patch

- The README explains what magplay needs to work, and its Quick start now runs without an indexer.
- `@magplay/client` 0.2.0: The player controls have a consistent icon set, **Stats** is a chart icon button, and its graphs appear straight away while data arrives.
- The home page help and documentation describe magplay as a player for the videos in torrents, without assuming films or shows.
- The player page no longer has a search field, which gives the video more height. Loading indicators look the same everywhere.
- Error notices show their action button to the right of the message.
- The MikroTik guide now lists which router models can run magplay and how much memory they have.
- `@magplay/client` 0.2.0: The panel shown while a video is loading is now a single card that lists download, conversion and browser as one timeline, with the suggested next step as a clear button. Its details open as a separate panel you can close, and Open in is no longer repeated there; use the one beside the title.
- `@magplay/client` 0.2.0: Pausing keeps the video on screen and ready to resume at once. After a minute the download and conversion stop, and Play starts again from the same position.

## 0.7.0

### Minor

- The data of old torrents is now also deleted to keep disk space free, so a cache limit larger than the disk is safe. The minimum free space (MIN_FREE_GB) rises from 0.25 GB to 1 GB, and eviction keeps up to 1 GB more than that free: if your disk has less, cached downloads are deleted as soon as you upgrade, so set it lower first to keep them. Deleted torrents stay under Recently opened and download again when played; torrents used in the last two minutes are never deleted. Settings → Debug has a new Clear torrent cache button that keeps your settings, and a torrent watched for a long time no longer counts as older than it is.

### Patch

- Double-tapping buttons on a touch screen no longer zooms the page.
- `@magplay/api-contract` 0.2.1: Settings now group related options under headed cards: Search and Explore in Sources, Video conversion in Playback, and Disk space in Storage. Conversion wording is shorter.
- Pages now only load from the magplay server itself (a reverse proxy that injects its own scripts or styles will be blocked), files from a torrent opened directly can no longer run scripts on the app's address, the keyboard shortcuts sheet is a native dialog, text follows the system text size, and links to other pages are prefetched on hover in browsers that support it.
- The keyboard shortcuts sheet closes with a click outside it, text follows the browser's text-size setting, and hovering a link prefetches the next page in Chromium-based browsers.
- Fixed the example Nginx reverse proxy configuration, which dropped the port. If you copied it and serve magplay on a non-default port, replace $host with $http_host in the Host and X-Forwarded-Host lines.
- A server without ffmpeg now shows the ffmpeg status as green "Not installed" instead of a warning, because playback without ffmpeg is supported.
- Pages now only load from the magplay server itself, and files from a torrent opened directly can no longer run scripts on the app's address. A reverse proxy that injects its own scripts or styles into pages will be blocked; see "Security headers" in docs/http-caching.md.
- Buttons are larger and tinted, and text fields have a clearer border, so what you press and what you type into look different. Settings rows and buttons are taller as a result, and the Player's controls over the video keep their compact size.
- Releases whose name ends in .mp4 or .m4v and names no video codec are now labelled likely direct (or likely remux for non-AAC audio).
- Saving settings and running maintenance actions now confirm in a short message over the bottom of the page, so buttons and text no longer move. Error messages stay until dismissed.

## 0.6.0

### Minor

- Settings → Playback has a per-device switch to stop this browser converting audio and repackaging MKV itself on servers without ffmpeg; the server does it instead. When a browser can't repackage a file, the player offers "Convert on the server".

### Patch

- When a browser's own conversion fails, the player now shows the Convert step as stopped instead of working.
- Recently opened torrents show the same playability labels as search results, with the size beside the name and the remove button kept at the top right on narrow screens.

## 0.5.1

### Patch

- On phones, Settings no longer scrolls sideways or hides its Save button, and the player's Fullscreen button stays on screen on the narrowest ones.
- While playback waits, the player now says what is holding it up (the download, the server's conversion or the browser), with the measured rate against what the video needs and real progress for the part of the file it is waiting for. The three steps stay in place and show which is fine, working, slow or failed. This replaces the four-stage playback flow and its More menu entry. Buttons over the video are now more compact than the page's own, and just as easy to tap.
- Fixed memory growing with every byte streamed, which could fill a small host's RAM and swap or get the container killed during playback or downloads.
- Player controls stay usable during playback waits, and a wait no longer makes the video area taller on phones. Pause now stops the conversion and the file download; Play continues from the same position, which can take a moment to start again.
- With no search source configured, the search box and home page now ask for a magnet link instead of offering keyword search.
- The MikroTik guide names the container device-mode failure and how to confirm container mode (short reset press or cold reboot).

## 0.5.0

### Minor

- magplay installs as a MikroTik RouterOS app: on RouterOS 7.22+, point /app at the repository's app store file and enable magplay.
- No trackers are added to torrents by default any more. magplay used to add five public UDP trackers to every torrent, which told five third parties what you open, and it did so for private torrents too. Set EXTRA_TRACKERS to a comma-separated list to restore that for public torrents; torrents flagged private now never get them. Magnets with no trackers of their own find peers through DHT until you set a list.

## 0.4.2

### Patch

- The image no longer carries node-datachannel, a 9 MB native WebRTC module magplay never used. WebRTC peers from `wss://` trackers are not supported; peers still connect over TCP and UDP.
- Other websites open in your browser can no longer add torrents, start or stop playback, or change settings on magplay, whether by posting to it or by loading its URLs. Before, only settings were protected. Scripts and other API clients work as before, as long as they send JSON with a JSON content type.
- The default image is 100 MB smaller (125 MB instead of 228 MB unpacked, 43 MB instead of 86 MB to download): its ffmpeg is built with only the codecs and formats magplay uses, and the browser's source maps are no longer shipped or served.

## 0.4.1

### Patch

- Seeking works again in a file that plays from a growing playlist when its duration can't be read in advance.
- `@magplay/playback` 0.2.1: Videos with 5.1 or other multichannel audio play on iPhones and other browsers without Media Source Extensions when the server has no ffmpeg, instead of never starting. If that conversion ever stops producing video, playback now fails with an error instead of waiting forever.
- Videos with 5.1 audio start sooner (about 5 seconds less video to download first) when the browser repackages them itself (a server without ffmpeg).
- `@magplay/torrent-engine` 0.0.1: Each torrent keeps 2 pieces in memory after a read instead of 20, so a watched torrent no longer holds 70–300 MiB of its pieces afterwards.
- If a reverse proxy serves dist/client/assets itself, give files without a hash in their name (search.js, style.css) no-cache instead of immutable; see docs/http-caching.md. Hashed chunks stay immutable.
- The Docker images cap the Node heap at 128 MiB, so the server stays inside a small container's memory limit without extra settings. Set NODE_OPTIONS to change it.
- Returning to a torrent or title after playback keeps the link back to your results or Explore filters. Settings locks editing while a save is in progress and picks up changes made elsewhere when you return to the tab, keeping unsaved edits. Picture in picture is hidden for videos that forbid it, and the search box no longer takes focus when Back returns to results.
- `@magplay/playback` 0.2.1: A server without ffmpeg uses about 100 MiB less memory while it converts a video for playback.

## 0.4.0

### Minor

- `@magplay/api-contract` 0.2.0, `@magplay/playback` 0.2.0: Seeking in a remuxed or converted video is now an ordinary seek. The player gets one playlist for the whole file, the server converts whatever part you jump to, and parts already converted play straight away when you seek back. Subtitles and the seek bar stay in step after seeks and audio switches. Files without a keyframe index (MPEG-TS, AVI) play from the start and can be seeked as far as conversion has reached.

## 0.3.0

### Minor

- `@magplay/api-contract` 0.1.0, `@magplay/client` 0.1.0, `@magplay/playback` 0.1.0: magplay runs without ffmpeg. Next to `ghcr.io/kasparsd/magplay` (unchanged: with ffmpeg) there is now `ghcr.io/kasparsd/magplay-core`, which has no ffmpeg: MP4/WebM play directly, MKV and AC3/E-AC3/DTS audio are repackaged in the browser (new `browser-remux` mode, whole-file timeline, seeking and audio switching without the server), `.srt`/`.vtt` files in the torrent still work, and anything that needs converting opens in an external player. A browser that cannot repackage a file itself (no Media Source Extensions) gets that repackaging done in Node and plays the result as HLS. Files are probed in Node instead of ffprobe, so `FFPROBE_PATH` is gone and ffprobe is no longer needed anywhere. On the full image a missing or broken ffmpeg is now a status warning instead of a failed start, and the transcode settings are disabled while it is missing. Container names in Details and the probe API are now short ids (`mp4`, `matroska`, `webm`).

### Patch

- The container images are smaller to download: about 40 MB without ffmpeg and about 90 MB with it.

## 0.2.1

### Patch

- Docker transcoding falls back to libx264 when hardware encoders cannot run.

## 0.2.0

### Minor

- Show honest title-based playback estimates: likely direct, likely remux, or needs transcode. Best release now favors the lowest estimated video effort without claiming that a title proves browser support.
- Add hardware-accelerated H.264 transcoding with CPU fallback.
- Broaden discovery filters beyond movies and TV: Explore now accepts every BitMagnet content type (music, audiobooks, ebooks, comics, games, software, and the rest), and search adds Audio, Software, Books and Other categories alongside Movies and TV.
- The player shows a stable Torrent → Server → Prepare → Player flow during playback waits, with measured progress and a selectable stage inspector. Pin Playback flow from More to keep diagnostics visible while watching.
- Completed downloads are shared until they have uploaded their own size. Watching keeps priority over uploads, and sharing can be turned off.
- Settings drops 'Preferred subtitles', 'Preferred audio' and 'Default speed': the Player already remembers every track and speed choice from its own menus, which was all those controls mirrored. Choices made earlier keep applying.

### Patch

- Remove the Settings section menu while keeping direct links to each section.
- Startup logs and Debug report the application version from the server's manifest, which releases now bump. Changes are recorded in the repository changelog from this release on.
- Settings shows the environment label beside the source name and renders an empty API key as an input, including for read-only environment sources.
- Move the connection speed test into Debug and remove the separate Connection section from Settings.
- Show Debug server details and resource metrics as label-value rows instead of a grid of tiles.
- Stop caching the resolved asset-link map in memory, so pages always use the current build's hashed CSS and script URLs.
- Update source headings as URLs change, report connection limits without guessing the cause, and keep save confirmations accurate when returning to the page.
- Audio no longer runs ahead of video in converted (HLS) playback in Chrome and Firefox, most noticeably after resuming or seeking to a position. Playback resumed mid-scene now begins at the preceding keyframe with sound, instead of silent video before the audio joins.
- Defer hls.js playback until the manifest is parsed, so HLS streams (especially on slower or incomplete torrents) actually start instead of stalling after the playlist becomes ready. Also make Space/Spacebar reliably toggle play/pause across browsers.
- Settings marks fields that can be left empty — an indexer's API key, its indexer filter, the BitMagnet address — as "(optional)" next to their labels, and the API key field says when one is actually needed (Jackett and Prowlarr; plain Torznab feeds usually don't).
- Remove device-scope notes from Settings and keep section descriptions focused on their contents.
- Scripts and the stylesheet are now served under content-hashed `/assets/…` URLs that caches may keep for good, and pages always revalidate, so a new release shows up on reload even behind a caching reverse proxy. Purge any proxy cache stored with an overridden TTL once after upgrading.
- The Player page now has the status button and Settings gear in its top bar, like every other page.
- Restructure README around end-user goals; move HTTP API, caching policy, and dependency tables to docs.
- Remux non-faststart MP4s instead of playing them directly, so playback can start before the file's trailing metadata atom arrives.
- Fix a large empty box in the Settings Playback heading: its status slot shared the player wait-overlay's element id, so the global stylesheet gave it the overlay's huge padding.
- Use clearer labels and help text in Settings for source URLs, video conversion and disk limits.
- Show source status as a colored dot and plain text instead of a bordered badge, making it distinct from the Test button.
- Reuse cached torrent data when reopening a previously viewed torrent: save file mtimes after the first load and pass them back on reload so WebTorrent trusts the cached pieces instead of re-hashing or re-fetching them from peers.
- Torrents without videos offer a primary file or archive download and clear download-only labels. Small file sizes display bytes or KB instead of rounding down to 0 MB. The adult-content setting now explains that it applies to Explore and its title pages, not source search results.
- Settings adapts source guidance to its type, disables resolution while transcoding is off, adds section links, and makes diagnostics more compact and readable on phones.
- Converted playback keeps the picture, sound, clock and subtitles together after a resume or seek. Open-GOP video no longer drops a frame at each segment boundary.
- Refresh README screenshots and captions.
- Indexer sources no longer carry a configurable name; their display name is taken from the address's host, keeping the full hostname or IP instead of only its first label.
- Restore the `--accent` token for the torrent download-progress bar instead of a hardcoded colour.
- Remove horizontal separators between Settings sections; headings and spacing separate them.
- Previously opened torrents show their saved file lists without waiting for peers or checking cached video data again.
- Merging the release pull request tags that version and publishes its container image.
