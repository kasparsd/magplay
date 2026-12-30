# User interface

How the browser client should look and behave, the Player roadmap, and the open UI cleanup work. [The README](../README.md#first-search-and-playback) describes what each page does today; this document owns the expectations those pages are held to. Priorities for larger work stay in [the roadmap](roadmap.md).

## Expectations and concepts

### Who it is for

One person (or a household) on a trusted local network, on a laptop, phone or TV-adjacent device. There is no login; [users](users.md) are picked by name. Configuration is optional: everything works from env vars, and Settings (`/settings`) edits the same values in the browser, with env vars taking precedence. The interface should feel like a quiet utility: find something, see whether it will play here, play it.

### Pages and URLs

- Seven pages, each with its own URL: Search (`/?q=`), Explore (`/explore`), Title (`/title/…`), Torrent (`/t/<infohash>`), Player (`/play/<infohash>/<file>`), Audio (`/listen/<infohash>/<file>`) and Settings (`/settings#<section>`, whose first section, Users, starts with the selected user's profile). Back, reload, bookmarks and new tabs must all work, so state that matters (query, filters, selected file) lives in the URL, not only in memory.
- Every page shares the same header, two rows aligned with the page column. The **top row** holds the `magplay` home link (“mag” in the text colour, “play” in the accent), the main menu with **Explore** first (marked as current on Explore), and the status button, Settings gear and the current user's face (a menu to switch user) at the right. The **search row** below holds the search field and a primary Search button across the whole column, at every width; the Player and Audio pages have no search row, so what plays gets the height, and its back link returns to the torrent. The header isn't sticky: two sticky rows take too much of a phone. The search box keeps the last query in this tab (`sessionStorage`), except on the home page. Its placeholder offers keyword search only when a source is configured (“Search or paste a magnet link…”, otherwise “Paste a magnet link…”), and the home page help follows the same rule, linking to Settings → Sources. The client reads this from the `sources` status check, which exists only while there are no sources.
- Last in the top row is the current user's face, which opens **Who's watching?** to switch ([users](users.md#choosing-a-user)).
- The main menu is text, not a button: muted at rest, full colour on hover, and underlined in the accent on the page it names. The status button and gear are **light** controls: no border or fill at rest, the button hover look on hover. The right side has the two of them, each at least 40 px square. The **status button** shows a status dot (green, amber, red, or a hollow ring while required checks haven't run) and a problem count (hidden at 375 px), and its accessible name carries the state ("Status: 2 problems"). It opens a panel with a headline, every check worst first (each problem with a plain message and one link to the setting that fixes it) and a Debug details link. The panel shows what is wrong now, not a history of changes. The **gear** is a plain link to `/settings`, named "Settings", with no menu. The status button never claims health it hasn't measured, and it polls only while the tab is visible. Page scripts add both by importing `lib/topbar.ts`.
- Settings (`/settings`) is one page, not panes: every section (Sources, Playback, Storage, Users, Debug) is stacked in order in a single readable column, each a `<section>` with its own id, so `/settings#sources` scrolls to it and status fix links land there. There is no section menu; the section anchors remain available for direct links and status actions. Headings and spacing separate sections, without horizontal rules. It holds only what a person tunes: ports, job limits, timeouts and the like stay env-only. Section descriptions explain what each section contains, without device-scope notes. Editable settings on the page are server settings, except Playback’s “Convert on this device”, which is stored in this browser; the Users section lists [users](users.md). A section with a failing check shows a dot by its heading. Server edits collect in a save bar and are saved together, with errors inline under their field; a successful save closes the bar and says what was saved in a [snack](#snacks). The speed test is a card under Debug, with connection status actions linking to `/settings#debug`. Warnings name the failed download-speed or latency limit without guessing a cause. Its results stay in the browser that ran the test; the Player remembers its own preferences. A value set by an env var is read-only and names the variable; other rows carry no env-var notes. A field that can be left empty says "(optional)" next to its label, and source guidance follows the selected type, with an indexer filter only for Jackett and Prowlarr; switching types preserves entered values. Source headings update to the URL hostname while typing, without moving input focus. With no sources, the form to add one is already open.
- The status menu and Settings page were designed from [this mock-up](https://claude.ai/artifact/VGDQJ8ue6DFgcH7Mni2tuB); implementation details are in [architecture](architecture.md#settings-and-status).
- The built-in index is the first card in the list of search sources, because a search asks it like the others. It can't be removed, so it has a switch where the others have Test and Remove, with the same status text.
- Explore's sources are a list of the same cards, but fixed: the built-in index, then BitMagnet. Explore uses only the first that is on, because their titles, counts and pages can't be merged, so each card says “In use”, “Off” or “Not used”. Test checks BitMagnet's unsaved address.
- A source set in the environment shows “Set in the environment” beside its name, with a colored status dot, muted status text and a Test button alongside. Source status has no badge border or background, so it reads as information rather than an action. An empty API key renders as a password input, disabled without an edit prompt for an environment source; an existing key stays masked and is shown as “Saved”, with a Replace button when editable.
- Every settings card has a heading, and related settings share one card: Sources has Search (sources, timeout) and Explore (its sources, adult content); Playback has Video conversion and Watch history; Storage has Disk space and Sharing; Debug has Server, Speed test, Log and Maintenance. A setting's action comes before its result.
- Settings labels name the value or action directly: “Source URL”, “Convert unsupported video”, “Minimum free disk space” and “Conversion cache limit”. Help explains what changes, what to enter, or when a limit applies. Avoid conversational filler, vague quality claims and phrases such as “for everyone”.
- Playback holds one “Video conversion” card: the server controls and “Convert on this device” sit together, since the device setting only applies when the server has no ffmpeg; the two conversion switches are next to each other. Rows that need ffmpeg say “Needs ffmpeg on the server.” instead of repeating a long explanation.
- Conversion resolution is disabled while video transcoding is off, follows unsaved toggle changes, and keeps its selected value. Actions name their operation: “Run speed test”, “Clear torrent cache” and “Clear conversion cache”. Debug → Maintenance holds both clear actions, each confirmed with a second click; the torrent one reports how many torrents’ data and how many bytes it deleted and how many it kept because they are in use, and shows an error when some couldn’t be deleted. While an action runs, a spinner covers its button’s label so nothing moves; the result is a [snack](#snacks).
- Back links name where they go ("← Sintel", "← Results", "← Explore") and only appear when that destination is the real previous step (`lib/back.ts`). After a direct visit the torrent page has none; the title page falls back to Explore.
- History is intentional: a new search and each applied Explore filter change (type, sort, genre, year, quality) is its own entry, so Back steps back through them before leaving the page. Browser-side filters on Search and Title, and Search’s category, replace the entry, and "Show more" adds none.
- Malformed URLs fall back to defaults (for example an unknown Explore `type` becomes `movie`) instead of showing a validation error.

### Discovery types

Explore offers Movies and TV, Music and Audiobooks, Books and Comics, Games and Software, Adult and Uncategorized. The built-in index, or BitMagnet while that is off or doesn't fetch IMDb's titles, supplies the classification. `content.showAdult` defaults to false and excludes classified adult Explore/title releases; requesting the Adult type while disabled returns a readable refusal. It does not filter generic Torznab/Prowlarr search results. The setting is labeled “Show adult content in Explore” and its help explicitly states that source search results are unaffected.

Explore's types are named as in BitMagnet, and the built-in index maps them to its Newznab categories: Movies (`movie`), TV (`tv_show`), Music (`music`), Audiobooks (`audiobook`), Books (`ebook`), Comics (`comic`), Games (`game`), Software (`software`), Adult (`xxx`) and Uncategorized (`unknown`). Search uses Torznab categories All, Movies (`2000`), TV (`5000`), Audio (`3000`), Software (`4000`), Books (`7000`) and Other (`8000`).

### Home page and watch history

Without a search, the home page shows **Continue** and then **Recently opened**; a torrent is in one of them at most. A Continue row has a round button that plays at once, the torrent's name linking to its files, the episode with the time left and when it was watched (“Next: S01E04 · watched S01E03 2 h ago” after a finished one), and a bar of how far it was watched. An album or audiobook reads the same way with its track (“Next: 02 - Second Song · played 01 - First Song 2 h ago”). Recently opened rows are release rows with what was played last and how much is on the server. Each row has ✕ and each list **Clear all**. With neither list, the home page explains how to start. Each list shows ten rows; **Show more** reveals the rest.

Nothing here asks for confirmation: removing, clearing and forgetting happen at once and the snack offers **Undo**. The levels, resume behaviour and the choice between shared and browser history are in [watch history](progress.md).

On the torrent page a file says “✓ Watched” or the time left in words, because the bar under it is the server's download. A track says “✓ Played”.

### Download-only torrents

A torrent with no video or audio files has a primary **Download file** action for one file or **Download all (.tar, size)** for multiple files. Its file names and per-row Download links download the corresponding file. Small file sizes use bytes or KB rather than rounding nonempty files down to 0 MB. The page explains “No video or audio files to play in this torrent. Download the files or open it in your torrent client.” The More menu keeps the magnet/torrent-client handoff and copy action. It does not advertise Play or a playback playlist for books, software or other files that don't play.

Mixed torrents retain Play/Resume as the primary action, the video/external-player menus and the whole-torrent download in More. Other files remain in their disclosure with direct downloads; audio files among them also have ▶ and a menu. Release lists use neutral notes: “Download (.exe)”, “Download archive (.iso)” or, once a cached file list establishes that nothing in it plays, “Download only · no video or audio files”. These notes describe the available action. WMA, WavPack, AIFF and APE files count as downloads, because the probe can't read them.

### Albums and audiobooks

A torrent with audio and no video lists its tracks with ▶, like episodes, in disc and track order, with a heading per folder when there are several (CD1, CD2). The main button is Play, or Resume with the track's name.

The **Audio page** has the player's dark band with the cover, title, artist and album over the same seek bar and controls: previous, back 10 s, play, forward 10 s, next, mute, volume, time, speed and ⋯. Below are the title row with Open in, the track list and Details. There is no fullscreen, picture in picture, subtitles or Stats. **P** plays the previous track, or restarts one that is more than 3 s in; the other keys are the player's.

- **Tracks change without loading a page**, and the next one starts at once, without the video's 10 s countdown. A new page per track would run into autoplay blocking and stop music on a locked phone. The URL follows the track, so reload and bookmarks work.
- **Choosing a track starts it from the beginning.** Opening the page resumes only files of 10 minutes or more ([resuming](progress.md#resuming)).
- **Covers come only from the torrent**; nothing is looked up elsewhere. An image named `cover`, `folder` or `front`, or the only image, wins over the picture embedded in the file, and the track's own folder over the rest. Without one, the band is laid out for the text alone, not with an empty frame.
- **Tags are read for the current track only**, so the list shows file names and opening an album doesn't fetch the start of every file.
- A track that can't play says why, and Previous, Next and the list still work.
- Below 600 px the transport buttons get a row of their own, so none is dropped.
- When the browser blocks autoplay the page shows Play. The video player's muted start makes no sense for audio.

### Honest states

Every list or panel has four states, and each is visible and distinct:

- **Loading:** a short label with a spinner, in the place the result will appear, never a snack. There is one indicator, `loading()` in `lib/ui.ts` (`setStatus(…, 'busy')` for a status line); the Player’s busy chip and a busy button use the same spinner. Controls that depend on the result (Show more, filters for the other type) are hidden or cleared, never left showing stale data from the previous request.
- **Empty:** a sentence that says what is empty and what to try next. A first-run page is never blank.
- **Error:** plain language, not raw API validation text, and visible without hovering (a failed search source says why under the chips). Offer a retry only when retrying can help; it reruns the request on the page (`setError` in `lib/ui.ts`) instead of reloading. A permanent error (no such file) offers the way back instead.

Notices have three looks. Progress and counts ("Searching…", "12 results") are plain text in the normal colour, with a spinner while busy. An error is one bordered card (`p.status.error`, set by `setError` in `lib/ui.ts`, the only place that gives an alert its `role="alert"`): what failed in bold in the error colour on its own line and the reason in the normal text colour, with a Try again button to the right when retrying can help (under the text when there isn’t room). An empty list ("Nothing found.") is the same card with a neutral border (`p.status.empty`). Source failures under search results and Settings load failures use the error card too. There is no separate warning colour: a warning is a notice. Two small exceptions stay one line of error-coloured text because a card would not fit: the Settings save bar and the red chip that marks a failed source. Results of actions are [snacks](#snacks).

The third is the notice card (`setNotice` in `lib/ui.ts`), for a state the person can act on: a status dot or spinner, a title, one line of text, then the main action and at most one other. The same card shows how the action went. It offers the built-in index on the home page and after a failed search while no search source is set up. It never appears when `MAGDEX_ENABLED` decides the setting, and nothing turns on without the click. While the index is the only source, a search without matches says that it is still filling, with its torrent count.
- **Ready:** the content.

### Snacks

A snack confirms something the person just did (a save, a maintenance action, copied diagnostics) without adding text that moves the page. It sits over the bottom edge, above the save bar when that is open. A success leaves after four seconds, or ten when it offers an action such as Undo; an error is announced as an alert and stays until dismissed; at most three show at once. `snack()` in `apps/client/src/lib/snack.ts` is the one way to show one. State that belongs to a place stays there: field errors, a failed save in the save bar, list loading and empty states, source test results and the Player’s overlays.

Numbers shown side by side must mean the same thing. A seeder count, a release count or a genre count on one page should match what the next page shows for the same thing, or be labelled so the difference is obvious. A count the source only estimated is left out rather than shown as exact, and a list cut short by a limit says so.

### Playback first

- "Plays in browser" is the most important fact about a release and is shown wherever releases are listed, including Recently opened. Browser-playable releases can be sorted first, but the release that **Best release** picks must be visible and explained.
- The external-player route (Open in, ⋯ menus, Copy stream link) is a first-class alternative, not an error path, and offers the same actions everywhere a file appears.
- On the Player page the video, its controls and the title row fit in the viewport together on common laptop and phone sizes. The video is as large as the viewport allows for its aspect ratio (see [Theater layout](#2-theater-layout-by-default)).
- Every playback mode (direct, remux, transcode) uses the same player chrome, and every control, including Audio and Subtitles, works in fullscreen (see [One player chrome](#1-one-player-chrome-for-every-mode)).
- Technical detail stays out of the way until asked for: file facts (codecs, container) in [Details](#player-details-and-stats), live numbers (peers, conversion, buffer) in Stats. It uses human labels ("MP4", "MP3 stereo"), not raw probe strings. During a playback wait, show the evidence that explains the wait directly on the video, including file availability, conversion speed and buffered seconds.

### Pause

A paused video stays loaded for a minute: the frame stays on screen, Play carries on at once, and the download and conversion keep going, so a short pause also builds up the buffer. After that minute the playback is released: the server session and its ffmpeg, the browser's own requests and repackaging, and with them the file download all end, and the video area goes blank. Play then starts a new session from the same position. Seeking while paused restarts the minute; choosing another audio track releases at once, as does leaving the page.

Pausing before the video has started to move calls the start off immediately, so a long wait can be stopped; the play control reads Pause from the moment playback is requested. A pause from picture in picture, the system's media controls or an iPhone's fullscreen player behaves the same. Seeding of a complete torrent is a separate setting and continues. A shared file probe or an embedded subtitle extraction already running on the server finishes within its own deadline.

### Playback wait explanations

A wait answers three things: what is holding playback up, how far along it is, and what to do. The panel over the video is one rounded card holding, in order, a one-line verdict naming the cause, one line saying what was measured, the three steps **Download → Convert → Browser** as a timeline, and a row with **Details** and the time waited on the left and the recovery actions on the right. The first action is a filled button, so the way out is plain; any others are outlined, as is **Convert on the server** during an ordinary wait, because it changes a setting. The panel offers no external player: **Open in** is already beside the title. The [study and mocks](research/player-wait-simplified/proposal.md) record the planning input; this section owns the behavior. On 2026-11-30 the card with a timeline replaced three side-by-side bars, which read as three separate boxes with an easily missed action; a single bar with a sentence and an unboxed pipeline were mocked and passed over.

**A layout that holds still.** All three steps are always there, each with its own sign, name and one short value on one line, joined by a connecting line so they read as one story, and every line is a single line, so lines don't appear, wrap or move as information arrives or the cause changes. Where something that finishes is measured, a short bar beside that step fills to it and its value states the share; its place is reserved on every row. A sign carries the state as well as the colour, and the state is also given in words to assistive technology:

| Sign | State | Meaning |
| --- | --- | --- |
| ✓ green | fine | measured to be keeping up, or finished |
| spinning blue ring (a dot with reduced motion or forced colours) | working | waited on, with nothing shown to be wrong |
| ▲ amber | too slow | measured below what playback needs |
| ✕ red | failed | can’t continue as things are |
| ○ grey | no claim | not needed, not started, waiting its turn or unknown |

The step being waited on is also marked as the current one; none is when the wait can't be placed. Only a slow or failed step colours its words. Examples of values: “file complete”, “not needed” (direct playback), “waits for data”, “42 s ahead”, “0 s ready”, “unknown”.

| Verdict | Shown when | Progress | Actions |
| --- | --- | --- | --- |
| Loading the file / Checking the video format | the server reports that phase | the blocked stretch, if a read is blocked while checking the format | |
| No peers connected | a read is blocked and no peer is connected | | other release |
| Peers aren’t sending | blocked for 5 s with peers connected and no data | the blocked stretch | other release |
| Waiting for the end of the file | the blocked read is at the file’s end, where some containers keep their index | the blocked stretch | other release |
| Download is too slow | blocked, and the download is under 0.9× what playback needs | the blocked stretch | other release |
| Downloading from 0:57 / Waiting for the download | blocked, and the download is not shown to be too slow | the blocked stretch | other release |
| Conversion is too slow | recent conversion speed stayed below the playback speed, with little prepared | | other release |
| Converting video / Preparing the stream / Repackaging in this browser | nothing playable is prepared yet | | the server, after 10 s of in-browser repackaging |
| Converting up to 1:20 | a seek waits for a growing playlist to reach it | converted share of the way | |
| Connection is too slow | prepared video isn’t buffered yet, and the server measured it reaching this device slower than playback needs | | other release |
| Loading into the browser | prepared video isn’t buffered yet, or the whole file is on the server | | |
| Playback is waiting | status is out of date, or nothing identifies the cause | | |

Failed and lost sessions, request errors, a stream the browser rejects and blocked autoplay have their own verdicts and actions. A rejected stream (**This browser rejected the stream**, with the browser's own reason) marks the Browser step as failed; when the server's conversion failed too, that is the verdict, since it is the cause. Blocked autoplay marks the Browser step as current without showing it as working, since nothing happens until Play is pressed.

**Details** replace the card with a panel in the same place, holding what the card leaves out: the playback mode and its reason, the torrent’s peers and rate, how much of the file is on the server, the rate playback needs, the stretch being waited for, what is prepared and buffered, the playback speed when it isn’t 1×, and errors in full. Its heading and close button stay put while the facts scroll. The close button or Escape returns to the card; the panel also closes when the wait ends. Live charts remain in [Stats](#player-details-and-stats). On 2026-11-30 this replaced a disclosure inside the card, which pushed the actions out of view.

**What is claimed.** An incomplete file never makes the download the delay by itself: the server must report a read of the file that has had nothing to continue with for at least a second, and playback must have nothing prepared to go on with. If the server holds prepared video the browser hasn’t received, the wait is the browser’s, whatever the file’s completeness. The download rate is torrent-wide, taken as the median of about 12 seconds of polls; the rate needed is the file’s size over its duration times the playback speed, an average that is omitted when the duration is unknown. A download step’s bar counts the bytes received of about the next ten seconds of video from where the read stopped, stays on that stretch until it has arrived, and reaches 100% only when its pieces are verified. Conversion speed is measured over the last few seconds, excluding time paused ahead of playback. Low speed doesn’t establish CPU saturation, zero peers doesn’t mean a torrent is dead, and browser buffering doesn’t establish whether delivery or decoding is responsible. Status older than six seconds states no numbers and no cause. Old-session responses can’t describe a newer attempt.

**Size.** The panel ends above the seek bar and the control row, which no status, resume question or notice covers, and never changes the size of the stage. It is centred while it fits and scrolls when it doesn’t. As the room shrinks, the timeline lies down into three columns, type and spacing tighten and the time waited goes; on narrow videos **Try another release** shortens to **Other release** and **Convert on the server** to **Use server**; the verdict, measurement, steps and actions stay, down to a 320 px phone. Details, the time waited and the actions are always one row, so the card keeps its height; the time waited is the first thing cut. Buttons over the video use the compact control size (`--button-compact-*` in `style.css`), smaller than the page's own; on touch devices they also take taps above and below, for a target of about 44 px that on the smallest videos reaches mostly upward.

**Updates.** Polling and a change of cause update the panel in place, keeping an open Details panel, the actions and keyboard focus. Assistive technology hears a change of verdict, not each measurement. In a wait's first second only “Preparing playback…” shows, in the place it will keep as the rest appears. A deliberately paused or normally playing video shows nothing, except a compact advisory, without the steps, while conversion falls behind with little prepared ahead. Speed, subtitle and mute notices are a separate channel. The Start over offer on a resumed video and next-episode questions keep their own actions. A long error reason takes up to two lines, one on short videos, and is given in full in Details.

### Shared building blocks

- One release row component (`releaseRow` in `apps/client/src/lib/ui.ts`) for every release list: Search, Explore "Just added", Title releases and Recently opened. Name, badges, size and seeders always appear in the same places.
- Playback estimates come from the release name alone (video codec, 10-bit, audio and container) judged for **this device with the current settings**: the browser’s codec support and the server’s ffmpeg and transcoding (`playability()` in `@magplay/release-info`, following `decide()`). Row badges and the Playback filter use the same function, so they can’t disagree. Badges read “likely direct”, “likely remux” (repackaging or audio conversion), “likely transcode” or “can’t play here”. A name that states no video format gets no badge; an `.mp4` or `.m4v` name with no codec counts as H.264 unless it names HDR or another video format.
- One menu component, positioned so it never leaves the viewport, whichever side of the page its button is on.
- Shared formatting helpers for sizes, speeds, times and counts, including singular/plural ("1 seeder").
- Text from indexers is decoded once on the server (HTML entities) and treated as plain text in the client.
- The `hidden` attribute always hides an element, regardless of component styles.

### Visual and layout

- Dark, low-contrast chrome so video and titles stand out. One accent colour for actions and links; green identifies estimates that say a release plays, and observed ready states.
- Fields and buttons are different things and look it. A **field** (text input, select) sits on the page colour with a strong border (`--field-line`, about 3:1 against the page), no fill tint and no shadow. A **button** is flat: a quiet solid fill (`--btn`), a visible border (`--btn-line`), a medium-weight label and no shadow; hover and pressed change the fill. Variants: **primary** (solid blue, white text), **danger** (red outline), **light** (status and Settings) and **quiet** (a text action such as Clear filters). Fields, buttons and filters share 8 px corners (`--radius`) and are at least `--target` tall: 40 px, or 44 px on coarse pointers. A bare `button` gets the base style at no specificity; menu items, switches, snack close, the recent list’s remove, copy buttons and icon controls opt out. The segmented control is used only in Settings. **Switches and segmented choices** must read at a glance in every state a person can set: outlines are `--field-line` (at least 3:1 against the page), an off switch is an outline with a dark knob, an on switch or chosen segment is solid `--primary` with white. Never show state by a pale tint. A control that can't be changed (set by the environment, or depending on another setting) turns grey, not transparent: its position and labels stay readable, and its help or environment note, which is also its accessible description, says why. Both keep their states under forced colours. Controls over the video (the player chrome, the wait panel and its compact buttons) keep their own overlay look and smaller size. The styles are split by concern in `apps/client/src/styles/`.
- Spacing uses five steps (`--space-1` to `--space-5`: 4, 8, 12, 16, 24 px). Controls that act together are 8 apart (search row, filters under it), a list sits 12 below what describes it, page content starts 16 under the search row, and sections are 24 apart.
- Same side gutter on every page, including the Player. The Player's video band is the one exception: it runs edge to edge, and everything under it keeps the gutter.
- Text sizes are in `rem` and pages carry `<meta name="text-scale" content="scale">`, so type follows the browser's text-size setting, and the operating system's too in browsers that honour `text-scale`; fixed sizes remain for icon buttons and a few panel heights, which do not grow with it. The root font size is never set. Pages declare light and dark `theme-color`, and `accent-color` follows the accent so native controls match.
- Hovering or pressing a link to another page prefetches its HTML (Speculation Rules, served from `/speculation-rules.json`); API, stream, download and playlist links are never listed. Browsers without it just navigate. Cross-document view transitions are not used: Chromium aborts them with an error when a page navigates again while one runs, which this app's scripted redirects and Back handling do.
- Nothing is loaded from outside the server: no posters, fonts or scripts from third parties. Explore tiles have no posters, so their shape should earn its space instead of imitating a poster grid.
- **Touch devices** behave like an app's controls and a web page's content. Nothing zooms by accident: text fields and selects are never under 16px (iOS zooms into smaller ones on focus), and double-tap zoom is off on every control (`touch-action: manipulation`). Pinch zoom stays available; the viewport never limits scale. Holding a button or header link selects no text and opens no callout, while names, errors, logs and content links keep the browser's behavior. The browser's tap highlight stays, as it is the pressed feedback iOS gives every control. On coarse pointers menu items and small buttons grow to `--target` or take taps above and below; the icons over the video stay 40 px so they fit a 375 px screen. These rules are in `styles/touch.css`.
- Fields for searches, addresses and keys turn off autocorrect and capitalization, so hashes, magnet links and URLs stay as typed.
- Works at 375 px wide: no horizontal scroll, metadata wraps under names instead of squeezing them, and touch targets are comfortably sized.
- Search accepts a title, a pasted magnet link, or a bare BitTorrent v1 info hash (40 hex characters, or 32 base32 characters including a digit, so a long word is searched as a title), which is treated as a magnet link with no name or trackers. A hash is not checked further, since nothing can tell whether a torrent exists until a peer answers. BitTorrent v2 hashes (64 hex characters) are searched as titles, because the engine loads only v1. A valid BitTorrent v1 magnet produces one result without contacting indexers, using its display name (or info hash when unnamed), with size and seeder counts left unknown. Opening it retains its trackers and web seeds. Category filters do not restrict a direct magnet lookup; malformed or unsupported magnets show a readable error.
- Search shows its filters only once there is a query; the home page shows just the search row and recent items. A pasted magnet link or info hash has no filter row, so it can’t be filtered away.
- Labels hide only what the source can't add to: show the source name on search results only when more than one source is configured.

### Filtering release lists

Every list is narrowed by one row of dropdown buttons above it, wrapping on phones. A button shows its group name and, once set, its selection (“Quality: 4K, 1080p”, or a count past two) and turns blue. A filter with a resting choice (Size) shows its bare name until changed, and a chosen Category reads “Category: Movies”. Type and Sort always have a choice that says what it is, so their buttons show only that (“Movies”, “Most seeded”), keeping the group in the accessible name.

| Page | Filters | Runs |
| --- | --- | --- |
| Search | Category, Playback (several), Quality (several), Size, Sort | Category searches again; the rest filter in the browser |
| Title releases | Playback (several), Quality (several), Size, Sort | In the browser |
| Explore | Type, Genre (several), Year (several), Quality (several), Sort | Server |

- **Dialog.** A button opens a modal `<dialog closedby="any">` listing every option as native radios or checkboxes, with **Done**: under the button on wide screens, a bottom sheet on narrow (560 px) or short (500 px) ones. The options scroll between the title and Done. Closing returns focus to the button. A single choice commits on a click, Enter or Done; arrow keys only move it and Escape abandons it. A checkbox group has **Clear** beside Done, which unsets that group and leaves the dialog open. The dialog shows no title under its button (the button names it); the bottom sheet does. Options update in place when counts arrive.
- **When it applies.** Search and Title filters apply as choices change. Explore applies once when the dialog closes, if anything changed (one query and one history entry, because a closed page request doesn’t cancel the server’s BitMagnet query).
- **Playback:** Playable, Can't play, Unknown. “Playable” means likely to play on this device with the current settings; “Unknown” includes audio and software. The dialog says it is an estimate.
- **Quality:** 4K, 1440p, 1080p, 720p, SD, Other or unknown; an explicit `NNNNp` wins over “4K” or “UHD”. Explore lists BitMagnet’s resolutions. **Size:** under 2, 5 or 15 GB (decimal); a release of unknown size shows only under Any. **Sort:** Most seeded, Smallest, Largest on Search and Title; Most seeded, Newest on Explore.
- **Counts** on Search and Title respect the other filters, and an option that would show nothing is disabled. Explore shows only exact counts and never disables on an estimate; counts that are loading or failed (with Try again) are shown inside the dialog. Choices within an Explore group widen the results.
- **State.** Search filters live in the URL (`q`, `cat`, `play`, `res`, `size`, `sort`) and a new query resets them; Title keeps its own alongside `title` and `year`. A filtered list says “N of M results” (or releases), and **Clear filters**, at the end of the filter row, resets the filters, leaving the sort order, Search’s Category and Explore’s Type. Filters stay, disabled, while a search runs.
- **Limits are stated.** Search names the sources that returned their 100-result limit. A cut-off Title list links to Search all sources under the list, also when the filters leave it empty. **Best release** ignores the filters and says when they hide its choice.
- Explore has no playback filter: BitMagnet can’t filter by it, and filtering one page would mislead.
- An Explore card without artwork puts the title at its top-left.

### Accessibility and keyboard

- Controls have accessible names that match what is shown ("TV", not `tv_show`).
- Menus open and close with the keyboard, and Escape closes them.
- The **?** sheet is a native modal `<dialog closedby="any">`: the browser provides Esc, click-outside dismissal, focus return and an inert page behind it, and the player's keys are ignored while it is open. Menus stay `<details>` disclosures.
- The player keeps its keys: space play/pause, ←/→ seek 10 s, M mute. The keys added by the new chrome are listed under [One player chrome](#1-one-player-chrome-for-every-mode), and **?** shows them all.

## Player roadmap

Decided on 2026-10-17: replace the Player's controls with one overlay chrome for every playback mode, make a theater layout the default, then add a playback performance graph. Build them in this order; each step ships on its own. The options are mocked in [the performance graphs artifact](https://claude.ai/artifact/8p2zDto3EHRTj8ja7kheTm); F, G and B were chosen. Not built: D (a throughput chart on the Torrent page), E (a "Now" panel on the home page), H (immersive) and I (a side rail). The lanes later replaced the live rows in Details (see [Details and Stats](#player-details-and-stats)).

### 1. One player chrome for every mode

**Today.** There are two chromes. `direct` files get the browser's native controls (`video.controls = !hlsMode` in `apps/client/src/player.js`). Remux and transcode get the custom `#controls` bar in `public/player.html`, because every seek outside what the browser can still play starts a new session and the native timeline only knows that session. As a result:

- Controls look and behave differently from one release to the next.
- Audio, Subtitles and Open in sit below the video, so fullscreen can't reach them.
- The seek bar doesn't show what's ready, so a separate 3 px `#pieces` strip under it shows the downloaded parts of the file on a different track.
- Icons are emoji (🔇 renders in colour, ⛶ is missing from some fonts), and volume is mute-only.
- The bar takes 40 px under the video at all times.

**Design.** One chrome, drawn over the bottom of the video on a dark gradient, with the native controls always off.

- **Visibility.** The chrome is visible while paused, while a menu is open, while focus is inside it, and for 2.5 s after the last pointer move, touch or key press. While playing it fades out and the cursor hides over the video. In fullscreen the same rules apply.
- **Left to right:** play/pause, back 10 s, forward 10 s, mute with a volume slider, `0:22 / 26:06`, a flexible gap, **Next: S01E02** (only when there is a next file), Subtitles, Audio, Speed, ⋯ More, Fullscreen. More holds the Open in items, Download file, Copy stream link and Picture in picture, so the Player offers the same file actions as the torrent page's ⋯ menu.
- **Menus** open upward inside the video, use the shared `menu()` from `lib/ui.ts` (extended to open upward and stay inside the stage), and close with Escape. Subtitles and Audio list the same choices as today's selects. Choosing an audio track starts a new session at the current position (`start(position())`).
- **Seek bar.** The full duration, with four layers drawn on one track from bottom to top:
  1. *On the server*: `status.file.ranges` (fractions of the file's bytes, used as an approximation of time).
  2. *Converted by ffmpeg* (remux and transcode only): the session's `ready` ranges.
  3. *In the browser*: `video.buffered` ranges. Every mode plays on the file's own timeline.
  4. *Played*: 0 to `position()`, in the accent colour.

  `#pieces` and its 2 s background-gradient update are removed.
- **Seek tooltip.** On hover or drag, show the time under the pointer and what a jump there will do (`seekOutcome()` in `lib/seek.ts`):
  - Inside the browser buffer, anywhere in `direct` mode when that part is on the server, or inside a converted range: just the time.
  - Outside the converted ranges but on the server: "Converts from here". The seek is an ordinary seek; the server restarts ffmpeg there and the wait explanation covers the conversion.
  - Not on the server: "Not downloaded yet. Starts when peers send it."
  - Past the end of a growing playlist (a file without a keyframe index): "Not converted yet"; the seek stops at the converted end.
- **Title overlay.** In fullscreen only, the top of the video shows the title (see step 2) on a gradient that fades with the controls.
- **End of video.** The existing 10 s countdown to the next file stays on the video, as a card with **Play now** and **Cancel**.
- **Icons** are inline SVG with `fill: currentColor`. No emoji and no icon font.
- **Keys.** Space or K play/pause, ←/→ or J/L ±10 s, ↑/↓ volume, M mute, F fullscreen, C subtitles on/off (last-used track), N next file, `<`/`>` speed, ? key sheet. Keys are ignored while typing in an input or select, as today.
- **Media Session.** Set `navigator.mediaSession.metadata` (title, episode) and handlers for play, pause, seekbackward, seekforward and nexttrack. Hardware media keys and the OS Now Playing panel then work.
- **Remember choices** in `localStorage`: volume, mute, speed, and the preferred audio and subtitle language. The next file picks a track by language before falling back to track 1.
- **Narrow screens.** Below 600 px of stage width, the ±10 s buttons, the volume slider, Speed and the Next label hide. Next becomes an icon, and Speed and Picture in picture move into More. Touch targets stay at least 40 px.
- **Accessibility.** Every control is a real `<button>` or range with an accessible name that matches its tooltip ("Subtitles: English"). The seek bar is an `input type="range"` with `aria-valuetext` such as "0:22 of 26:06". Focus stays visible on the dark gradient.

**Implementation checklist**

- [x] Replace `#controls` in `public/player.html` with the new chrome markup inside `#stage`, and move the Audio/Subtitles selects into chrome menus.
- [x] Turn native controls off in every mode, and route `direct` mode through the same seek, time and buffer code as HLS modes.
- [x] Add the SVG icon set and a `chromeVisible` timer with the visibility rules above. Hide the cursor while hidden.
- [x] Draw the four seek bar layers from `status.file.ranges`, `cur.offset`/`produced` and `video.buffered`. Delete `#pieces`.
- [x] Add the seek tooltip with the four outcomes, and the "Starting at…" message for restarts.
- [x] Add More (Open in, Download file, Copy stream link, Picture in picture) and Speed menus. Make `menu()` open upward and stay inside the stage.
- [x] Add Next to the chrome and remove the `#next` card. Keep the end-of-video countdown card.
- [x] Add the new keys and the ? key sheet. Update the keyboard expectation above if any key changes.
- [x] Add Media Session metadata and handlers.
- [x] Persist volume, mute, speed and audio/subtitle language. Pick tracks by language on the next file.
- [x] Narrow layout below 600 px, checked at 375 px in portrait and landscape. *e2e at 375 × 812 and 812 × 375 (both under 600 px of stage): ±10 s, volume and Speed hidden, Next as an icon, Speed in More, every control at least 40 px and inside the stage, no sideways scroll. Checked in Chromium only; real phones are roadmap item 1.*
- [x] e2e: the chrome appears in direct and HLS modes, Audio and Subtitles menus work in fullscreen, a seek outside the converted range restarts the session, and keys work.

### 2. Theater layout by default

**Why.** Today the video sits in the 1200 px `main.wide` column, capped at 80vh. That wastes width on 2.39:1 video (a 1440 × 900 laptop shows 1168 px of a possible 1440) and still pushes the options, Next and Details below the fold at 800 × 600. Going edge to edge only helps width-bound video. A 16:9 episode is height-bound, so the layout has to size the video by both.

**Design.**

- The stage moves out of `main` into a full-width black band directly under the top bar. Everything below stays in the 1200 px column with the normal gutter.
- The video gets the largest box that fits both limits:

  ```css
  #stage { --ar: 16 / 9; width: min(100%, calc((100dvh - var(--topbar-h) - var(--title-row-h)) * var(--ar))); margin-inline: auto; }
  ```

  `--ar` comes from the probe: `info.video.width / info.video.height`, corrected by the sample aspect ratio when the probe reports a non-square one. It stays 16:9 until the probe returns, so the page doesn't jump twice. `--topbar-h` and `--title-row-h` are measured once and on resize, not hard-coded.
- **Title row** under the band, one line where it fits:
  - Left: the back link to the torrent and the title. The title is the parsed name and episode ("Playback fixtures · S01E01"), using `episodeLabel`, with the file name moved into Details.
  - Right: **Open in**, then the **Stats** icon button. Where they don't fit beside the title they wrap under it, on the left (see [Details and Stats](#player-details-and-stats)).
  - Audio, Subtitles and Next now live in the chrome, so they leave this row.
- Details stays below the title row.
- **Phones.** In portrait the band is full width and the title row wraps under it. On screens at most 500 px tall (landscape) the video takes the whole height: the page scrolls it into view on load and on Play, and the header and title row are one scroll away.
- **Fullscreen** uses the band, so the chrome, its menus and an open Stats panel come along.
- With a 2.39:1 video on 1440 × 900, the video is 1440 × 602 px. With 16:9 it is about 1305 × 734 px with black pillars. In both cases the title row and the Details link are above the fold.

**Implementation checklist**

- [x] Move `#stage` out of `main.wide` in `public/player.html` into a full-width band, and keep `main.wide` for the title row and Details.
- [x] Set `--ar` from the probe (with sample-aspect correction) and apply the sizing rule. Measure `--topbar-h` and `--title-row-h` on load and resize.
- [x] Build the title row with the parsed title, back link, Open in and Details. Move the file name into Details.
- [x] Check the layout at 1440 × 900, 1280 × 800, 800 × 600, and 375 × 812 in both orientations, with a 2.39:1 and a 16:9 file. Nothing scrolls sideways, and the title row is above the fold on laptops. *The layout e2e runs every size for a 16:9 and a 2.39:1 (478 × 200) fixture: aspect ratio kept, as large as fits, title row above the fold except in phone landscape, no sideways scroll. Chromium only.*
- [x] e2e: the video box keeps its aspect ratio and fits the viewport at desktop and phone sizes.
- [x] Close the related cleanup items below (Player fit, Player gutter, Open in without Download).

### Player details and Stats

Decided on 2026-11-30, replacing two toggle buttons (ⓘ Details and Performance) whose panels both opened below the fold, so the graphs couldn't be watched with the video, and whose live numbers overlapped. Tabs under the title (still below the fold) and an overlay on the video (covers the picture, cramped on phones) were mocked and passed over.

- **Details** is a native `<details>` under the title row, collapsed. It holds the facts that don't change during playback: mode, file, container, video, audio and encoder.
- **Stats** holds everything live. Its button is a chart icon (there is no shared convention; ⓘ would read as file information). The button, the **I** key and **Show stats** in the ⋯ menu toggle it, also when playback is stuck. Before the first sample the charts are drawn empty, so nothing moves when data arrives. At 900 px wide and 501 px tall or more it sits beside the video in a 320 px dark column, the video narrows to make room, and it goes fullscreen with the video. Otherwise it opens under the title row, above Details, and isn't part of fullscreen.
- Under the buttons rather than above them, Details can open without moving them, and Stats lands next to its own button.

**Icons.** One outline set on a 24 px grid with 2 px rounded strokes; only play, pause, next, the speaker and the ⋯ dots are solid. Text controls (**Next**, speed) are plain labels without outlines, like the icons beside them. An active choice (subtitles on) gets a short straight bar under its icon.

### 3. Playback performance graph

**Why.** A single snapshot of ffmpeg speed, peers and buffer doesn't show, when playback stalls, whether the swarm, the server CPU or the browser was to blame, or whether a release can keep up before you commit to it.

**Design.** The [Stats panel](#player-details-and-stats) shows how much of the file is on the server, then three lanes on one 3-minute time axis:

1. **Swarm:** download speed as an area, with the peer count as a label.
2. **Transcoder:** ffmpeg speed as a line against a dashed 1× realtime line, with ffmpeg CPU as a faint area behind it and shaded spans where ffmpeg is paused 240 s ahead. CPU is a share of all cores the server may use (a container's limit counts), so 100% means the server is saturated. The label says when ffmpeg has finished.
3. **Buffer:** seconds converted ahead of the playhead as an area, and the browser buffer as a line. Its label counts the stalls and names what each waited on, such as “1 stall: browser”.

A stall (`waiting` until `playing`) is a red span in the lane it waited on, as the wait panel diagnosed it: Swarm for the download, Transcoder for the conversion, Buffer for the browser or a cause that isn't known.

Each lane's label shows the current value; beside the video it sits above the lane's plot. In `direct` mode the Transcoder lane is hidden and the Buffer lane shows only the browser buffer.

**Data.** Most of it already arrives in the 2 s `/api/torrents/:ih/status` poll. Keep the last 90 samples in memory on the page. A reload starts empty, which is acceptable for this step. Two server fields are new: `fps` and `cpu` in `sessionStats`. `fps` comes from ffmpeg's `-progress` output, which the HLS sessions (`packages/playback/src/hls.ts`) used to discard. `cpu` is the ffmpeg process's CPU-time delta between polls divided by `os.availableParallelism()`. On Linux it comes from `/proc/<pid>/stat`. Where `/proc` is missing (macOS development), it is `null` and the CPU area is hidden.

**Implementation checklist**

- [x] Keep `fps` from `-progress`, and add `cpu` (share of all cores, or `null`) to the session state and the session stats in `packages/playback/src/hls.ts` (formerly `apps/server/src/sessions.js`), with unit tests that use a fake `/proc` reader.
- [x] Add both fields to the shared API contract types.
- [x] Add a 90-sample ring buffer in `apps/client/src/player.js`, fed by `pollStatus` and by `waiting`/`playing` events for stalls.
- [x] Draw the three lanes as inline SVG with the shared sparkline helper, using theme colours and the existing tokens, and redraw only while the disclosure is open.
- [x] Hide the Transcoder lane in `direct` mode and the CPU area when `cpu` is `null`.
- [x] Keep the "converts slower than playback" warning, and link it to the graph.
- [ ] Check it with a healthy remux, a transcode that falls behind, and a direct file. Healthy remux and direct were checked (screenshots in `docs/checkpoints/2026-10-17-player-redesign/`); a transcode that falls behind still needs a slow server, and CPU only shows on Linux. Moved to [roadmap item 2](roadmap.md#what-to-do-next).

### Later, if use calls for it

These were mocked alongside the steps above and are not scheduled.

- **Server-side history** (150 samples per loaded torrent, returned as `history` from `/status`). This lets the graph start filled after a reload, and it is a prerequisite for the next item.
- **Throughput chart on the Torrent page.** Download and upload areas, the peer count and an ETA for downloads that aren't being streamed.
- **"Now" panel on the home page.** A new `GET /api/activity` returns loaded torrents with their state and sparklines, live sessions, server load and cache use. Worth it once more than one person watches at a time.
- **Stats over the video** on narrow screens, where the panel under the title row can't be seen in fullscreen.
- **Side rail** on wide screens with the other videos in the torrent. It suits packs but leaves the rail empty for a single video, and would share the column with Stats.
- **Immersive layout** toggled with T: the video fills the viewport and the top bar fades with the chrome. It needs an exception to the shared top bar rule above.

## Cleanup todo

Findings from a visual walkthrough on 2026-10-17 (local server against BitMagnet, Chromium at desktop and 375 px widths). Ordered by priority: broken behaviour first, then misleading information, then consistency and polish.

### P1: broken behaviour

- [x] **The torrent page's More menu runs off the left edge of the screen.** `.menu-items { right: 0 }` in `public/style.css` opens every menu leftward from its button, which clips "Download all", "Copy magnet link" and the rest. Position the menu against the side of the button that has room.
- [x] **`hidden` is overridden by `button.button { display: inline-block }`**, so Explore's "Show more" shows while loading and on errors. Add a global `[hidden] { display: none !important }`.
- [x] **Explore keeps the previous type's genres while the new type loads.** Switching Movies → TV kept the first type’s genre chips and counts for 10+ s while the first, uncached TV query ran. Clear chips and the year/quality options on a type change.
- [x] **Invalid Explore `type`** (`/explore?type=tv`) shows the raw message "type must be movie or tv_show", keeps "Movies" selected and shows "Show more". Fall back to `movie`.
- [x] **Unknown file number on the Player** (`/play/<ih>/9`) shows "No such file in this torrent" with a **Try again** button that can't help, leaves the Audio/Subtitles/Details controls showing with nothing in them, and the back link reads "← Files" instead of the torrent name. Offer only the way back and hide the controls.

### P2: misleading information

- [x] **HTML entities appear in titles** (`Beltesassar&#39;s Short Animation Festival`). Decode them in the source adapters (`src/sources/`), once, before normalizing.
- [x] **"1 seeders".** The plural is hard-coded in `apps/client/src/lib/ui.ts` (`releaseRow`) and `apps/client/src/explore.js` (`renderTile`). Add a shared count formatter.
- [x] **The Explore tile and the Title page disagree about seeders.** One tile said 446 seeders, but the Title page sorts browser-playable releases first, so the top rows have 1–5 seeders and the 446-seeder release (the one **Best release** picks) is far down a 73-row list. Show the release count in the Releases heading, and say what Best release chose (or show it at the top). *Done: the Title page lists releases most seeded first, like the tile; the heading reads "73 releases", the chosen row has a **best** badge and a line under the buttons says what Best release picked and why.*
- [x] **Explore tiles report `releaseCount: 1`** for titles with many releases (one had 73). Nothing displays it yet; fix or drop the field before something does. *Dropped: a page of 100 releases only holds some of a title's releases, so no count is claimed; the Title page has the full list.*
- [x] **Genre counts don't add up.** A genre showed 670 while the year menu showed 13,371 for 2026 alone, and TV genres are in the tens of thousands. Find out whether genre counts come from a capped sample or a different query, and make them comparable or label them. *Cause: BitMagnet answers within an aggregation budget and returns Postgres planner estimates (`isEstimate`) past it; genre estimates were about 100× low (Drama ≈675, exact 82,587). Exact counts take 35–50 s per type and starved searches when both types warmed at once, so the server marks estimated counts and Explore shows those without a number.*
- [x] **No H.264 badge for one title.** `big_buck_bunny_1080p_h264.mov` gets no badge, probably because the name uses underscores, while another result in the same search does. Check the badge parser's separators.

### P3: consistency

- [x] **Release lists look different on each page.** Search uses a table with Size/Seeders columns (`renderResult` in `public/search.js`); Explore "Just added" and Title use `releaseRow`. Use `releaseRow` everywhere and delete `renderResult`.
- [x] **The header search box empties on every page except Search,** so the query disappears after opening a torrent. Keep the last query (URL or `sessionStorage`).
- [x] **"← Results" appears on torrent pages not reached from a search** (direct links, Explore, recent list). Show it only when there is a search to go back to; otherwise link to where the user came from.
- [x] **The Player page has a different side gutter** from the other pages. Fixed by [Theater layout](#2-theater-layout-by-default).
- [x] **Open in on the Player has no Download file option,** while the torrent page's ⋯ menu does. Offer the same file actions in both. Fixed by the More menu in [One player chrome](#1-one-player-chrome-for-every-mode).
- [x] **More → Copy infohash does the same thing as the clickable ID** next to the torrent's metadata. Keep one. *Already done in e19b257: only the ID button remains.*
- [x] **Screen readers hear "tv_show"** for the Explore Movies/TV switch. Give the radios proper labels.

### P4: polish

- [x] **The Player doesn't fit the viewport.** At 800×600 the full-width video pushes Audio/Subtitles/Open in below the fold. Fixed by the sizing rule in [Theater layout](#2-theater-layout-by-default).
- [x] **ⓘ Details shows raw ffprobe values.** Container reads `mov,mp4,m4a,3gp,3g2,mj2` and unnamed audio tracks read "1. Track (mp3 2ch)". Map them to "MP4" and "MP3 stereo". *Audio now reads "MP3 stereo" via `audioFormat` (Player step 1). The container now reads "MP4" via `containerLabel` (checked in the layout e2e).*
- [x] **The source label repeats on every search row** ("BitMagnet") with a single source configured. Show it only with more than one source.
- [x] **Odd spacing on the Torrent and Title pages.** The torrent page has an empty band between the title and "3 files · 276 MB", and the Title page has a large gap above "Releases".
- [x] **An unknown torrent's heading is the 40-character infohash** until metadata arrives. Shorten it (`dd8255ec…`).
- [x] **The Search home page is blank on first run.** With an empty cache there is nothing under the search bar. Add a line of help or a link to Explore. Recent items also can't be removed. *A removed item is hidden in this browser until it is opened again; the cache is untouched.*
- [x] **Mobile wrapping.** At 375 px "last played just now" wraps under the file name on the torrent page, and Explore's "Just added" meta line (time · size · seeders) squeezes release names until they break mid-word. Put meta under the name on narrow screens.
- [x] **Explore tiles are tall blocks of colour with only a name.** Without posters the 2:3 shape wastes most of the screen. Try a shorter tile or a dense list view so more titles fit. *Tiles are now 88 px cards, about twice as many per screen.*

### Discovery friction (roadmap item 7)

- [x] **Filter history.** Each Explore filter change and each new search is a history entry; Back steps back through them, and the page follows the URL on Back/Forward.
- [x] **Visible local retries.** Failed searches, Explore pages, genre counts, title and torrent loads show **Try again**, which reruns the request on the page.
- [x] **Selected genres outside the top chips.** A genre chosen from a link or a narrower filter keeps its chip even when it isn't among the 14 most common.
- [x] **Useful source errors.** A failed search source says why under the chips, with **Search again**, instead of a red chip with the reason on hover. A server with no sources configured says so (503) instead of an empty 502.
- [x] **Honest title-list truncation.** The Title page reads only the 100 most-seeded search hits for a name; when BitMagnet had more, the list says so and links to Search all sources.

## Debug logs

Settings → Debug shows time, severity and a readable message in each log summary; component and event identifiers stay in the expanded structured record with operation/request/error details. It also shows the server capture level and application-side loss count. Server facts and metrics use one label–value pair per row, with labels on the left and values on the right at every screen size. A list below the server facts shows processor and memory use and, while the built-in index runs, what its crawler does, as averages of the last five minutes; “Measuring…” stands in until there are two readings. Resource metrics are grouped under “Active jobs and limits” and “Storage and caches” disclosures. Polling updates their values without closing the groups or moving keyboard focus, and leaves expanded log records readable. Its severity filter only narrows captured records. Copy diagnostics includes the same sanitized tail; see [logging](logging.md) for capture, retention and metrics behavior.
