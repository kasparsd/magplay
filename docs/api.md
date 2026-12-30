# HTTP API

Reference for magplay's JSON/HTTP API. The README keeps a short summary; this
document holds the full table. Paths are relative to the server root.

Any HTTP client can use the API. A request other than GET or HEAD that a browser marks as coming from a page on another site (`Sec-Fetch-Site` other than `same-origin`, or an `Origin` that doesn't match the host) is a 403; requests without those headers, such as curl or scripts, are not affected. A request body must be `Content-Type: application/json` (415 otherwise).

| Method + path | Does |
|---|---|
| `GET /`, `/t/:ih`, `/play/:ih/:idx`, `/listen/:ih/:idx` | The pages: search, a torrent's files and activity, the player, the audio page. Every step has its own URL, so reload, Back, bookmarks and new tabs work. `/t?link=<linkId>` opens a link-only search result and switches to `/t/<infohash>` once resolved. Old `/player.html?ih=&idx=` links redirect. |
| `GET /api/explore?type=&genre=&year=&res=&sort=&page=` | A page of titles from the built-in index, or from BitMagnet when that is off or doesn't fetch IMDb's titles: `{titles:[{type, source, id, title, year, rating, runtime, overview, genres, links, seeders, playable, best}], hasMore}`. `source` and `id` are `imdb` and an IMDb id from the built-in index, usually `tmdb` from BitMagnet. `overview` is null from the built-in index. `type` is `movie` or `tv_show`, `sort` is `seeders` or `added`. Cached 60 s. |
| `GET /api/explore/facets?type=&genre=&year=&res=` | Genre, year and resolution counts under those filters: `{genres:[{value, label, count, estimate?}], years, resolutions}`. The built-in index counts titles, in under 0.1 s; BitMagnet counts releases and is slow on a big index (tens of seconds for TV). Cached 15 min, and BitMagnet's are warmed for both types at startup. `estimate: true` marks a count BitMagnet only estimated from Postgres statistics (genre estimates can be 100× too low); Explore shows those without a number. |
| `GET /api/explore/latest?type=` | The newest releases, matched or not |
| `GET /api/title/:type/:source/:id?title=&year=` | A title's metadata and its releases: the 500 most seeded in the built-in index, or in BitMagnet those among the 100 most-seeded search hits for its name. `truncated: true` when there were more |
| `GET /api/recent` | The home page lists from the user's [watch history](progress.md): `{continueWatching, recent}`, the same torrents without their files, 20 each. A `continueWatching` row has `next: {idx, name, season, episode, isAudio, position, duration, after, at}`; a `recent` row has `played` (the video played last, with its entry) or null. A torrent is in one list at most. |
| `DELETE /api/recent/:ih`, `DELETE /api/recent?list=continue\|recent` | Removes one torrent, or one whole list, from the home page until used again, keeping positions. Returns `{undo}`. |
| `GET /api/progress/:ih` | `{files: {[idx]: {position, duration, completed, at}}}`. Never loads the torrent. |
| `PUT /api/progress/:ih/:idx` `{position, duration, completed}` | Saves a video's or audio file's position; the server sets `at` |
| `DELETE /api/progress/:ih/:idx`, `/api/progress/:ih`, `/api/progress` | Forgets one video's position, a torrent's, or every position. Returns `{undo}`. |
| `POST /api/undo/:id` | Reverses one of those deletions, keeping anything saved since; 410 once used, or after 20 newer ones or a restart |
| `GET /api/search?q=&cat=` | Searches all sources; a magnet link or bare v1 info hash in `q` instead returns that one torrent without contacting them. Returns `{results: [{title, infoHash, magnet, linkId, size, seeders\|null, sources, badges, likelyDirect, playbackEffort}], sources: [{name, ok, count, error, ms}]}`, where `playbackEffort` is `direct`, `remux`, `transcode` or `null`, and `format.audioOnly` names the format of a release that is audio (`mp3`, `aac`, `flac`, `opus`, `ogg`, `alac`, else null), with results sorted by seeders, then size. 502 only if every source fails. |
| `GET /api/users` | `{users:[{id, name, face}], current}`; `current` is null until a browser picks one of several. History, meta and list routes act for that [user](users.md), and answer 401 without one |
| `POST /api/users` `{name}`, `PATCH /api/users/:id` `{name?, face?}`, `DELETE /api/users/:id` | Adds, changes or deletes a user; `face` is 0–8. The last user can't be deleted |
| `POST /api/session` `{userId}` | Makes this browser that user, in an `HttpOnly` cookie |
| `GET /api/meta?subject=`, `PUT /api/meta/:key?subject=` `{value}`, `DELETE /api/meta/:key?subject=` | The user's key/value pairs; keys are namespaced (`plugin.name`), values JSON of 64 KiB at most |
| `GET /api/lists`, `POST /api/lists` `{kind, name, public}`, `DELETE /api/lists/:id`, `PUT\|DELETE /api/lists/:id/items/:work` | The user's watchlist and playlists, and everyone's public ones |
| `POST /api/torrents` `{infoHash \| magnet \| linkId}` | Adds or reuses the torrent, waits for metadata (504 after `METADATA_TIMEOUT_S`) and returns `{infoHash, name, files:[{idx, name, size, isVideo, isAudio, isSub, season, episode}]}`, videos first, then audio in disc and track order. Nothing is downloaded until a file is streamed. `linkId` refers to a download link from a recent search (410 if it has expired). |
| `GET /api/torrents/:ih` | The same as `POST /api/torrents` with an infohash: loads the torrent if needed and returns its file list |
| `GET /api/torrents/:ih/status[?idx=&session=&pos=&tab=&need=]` | Live view of a loaded torrent (never loads one): `{loaded, activeStreams, downloadSpeed, uploadSpeed, downloaded, length, progress, files:[{idx, progress}], peers:[{address, client, type, downloadSpeed, uploadSpeed, downloaded, uploaded, share, choking}]}`. The player adds `idx` for `file: {progress, ranges}` (which also keeps the torrent loaded) and `session`/`pos` (its position in the file) for its HLS session's `{encoder, speed, fps, cpu, produced, readyUntil, ready, growing, paused, running, failed, error}` (which keeps the session alive); `speed` covers the last few seconds and is null while paused; a finished run that never paused keeps its average. `tab` (the player's id, with `idx`) adds `wait: {offset, forMs, received, total, nearEnd}` or null: what that player's reads of the file, or the probe's, are blocked on, measured over `need` bytes (at least one piece, at most 64 MiB). `ready` lists the converted time ranges on the file's timeline. |
| `GET /raw/:ih/:idx[/:name][?download=1&r=]` | The file, with `Range`, `ETag` and `If-Range` support. `download=1` adds `Content-Disposition: attachment`. Audio is sent as a type players accept (`audio/mp4` for `.m4b`, `audio/flac`, `audio/aac`). `r` names the reader, so status can report what it waits for. |
| `GET /tar/:ih[/:name.tar]` | Every file in the torrent as one tar archive (PAX headers), with known length and Range support for resuming |
| `GET /playlist.m3u?ih=[&idx=]` | `.m3u` for external players: one file, or every video in the torrent, or every audio file when it has no video |
| `GET /api/probe/:ih/:idx` | What the file holds, read from its headers in Node: duration, start time, container (`mp4`, `mov`, `matroska`, `webm`, `mpegts`…), video, audio and subtitle tracks, external subtitle files. A file without video also has `tags: {title, artist, album, albumArtist, track, picture}`, where `picture` says whether `/art` has one, and a `duration` that is right or null |
| `GET /art/:ih/:idx` | The picture embedded in an audio file: JPEG, PNG, WebP or GIF by its bytes, else 404 |
| `POST /api/play` `{ih, idx, audio, start, caps, browserRemux, tab}` | `{mode, reason, url, duration, session, growing, subtitles}`, or 422 with an explanation. A file without video is `direct` or 422, never converted. Stops the tab's previous session. Every mode plays on the file's own timeline; for HLS, `start` is only where conversion begins. `mode` is `direct`, `remux`, `transcode` or, on a server without ffmpeg whose page can repackage (`browserRemux`, default yes), `browser-remux` (`url` is the `/raw` file, `audio` the track index, no `session`). A page that can't (`browserRemux: false`) gets `remux` produced in Node instead of by ffmpeg. |
| `GET /hls/:session/:file` | `index.m3u8` (the whole file, or a growing playlist when `growing`), `init.mp4`, `seg_N.m4s` (answered once converted; a segment far from the running conversion restarts it there) and `sub_N.vtt` (every cue converted so far, on the file's timeline) |
| `DELETE` or `POST /api/play/:session` | Stops ffmpeg and deletes the session directory. `POST` is for `navigator.sendBeacon` when the tab closes. Sessions with no requests for 45 s are also stopped. |
| `POST /api/play/tab/:tab` | Closes a page activation, including a session whose POST result has not reached the browser yet; late requests for that activation are fenced briefly. |
| `GET /subs/:ih/:idx/:track.vtt` | Embedded text subtitle `track` as WebVTT (direct mode; reads the whole file), or `file.vtt` to convert a `.srt`/`.vtt`/`.ass` file in the torrent |
| `GET /api/status` | `{level, checks:[{id, label, level, required, value, message, action}]}`. Checks run when asked and are cached (sources and Explore 60 s, disk 30 s, ffmpeg once; a missing ffmpeg is `ok` with the value “Not installed”). |
| `GET /api/settings` | Server settings in use, secrets masked as `{set}`, with `meta[key] = {source: env\|file\|default, env, locked}` |
| `PATCH /api/settings` | A partial update, validated as a whole (400 with `fields` per key, nothing saved) and written atomically. |
| `POST /api/settings/test` `{key: 'sources', item}` | Checks a source with unsaved values; returns a check result |
| `GET /api/debug` | Version, uptime, ffmpeg versions, busy slots and limits, disk and cache use, and the bounded structured log tail plus capture level/drop count |
| `POST /api/debug/clear-torrents` | Deletes the data of every torrent not being streamed, loaded or used in the last two minutes, keeping saved metadata; returns `{removed, bytes, kept, failed}` |
| `POST /api/debug/clear-hls` | Stops every conversion and deletes its segments |
| `GET /api/speedtest` | Random bytes (up to 256 MB) for the browser's connection test |
| `GET /health` | 200 `{ ok, uptimeS }`; 503 once shutdown has begun |

See also the README's [Configuration](../README.md#configuration) and the
[HTTP caching](http-caching.md) reference.
## Jellyfin apps (experimental)

On unless `JELLYFIN_ENABLED=false`, magplay also answers a small part of Jellyfin's API on the same port, so Jellyfin apps can sign in as a [user](users.md) (any password), search, pick a version, play the file directly, resume, and mark favorites and watched. There is no conversion, and only music has pictures. Paths and query names are read in any case, and requests from other sites' pages are refused as on the rest of the API. A request with no matching endpoint is logged as `jellyfin.unhandled`. Films are in `apps/server/src/http/jellyfin.ts`, music in `jellyfin-music.ts`.

### Music

`/UserViews` lists **Recent** (`movies`, films and shows) and **Music** (`music`). Music holds the cached torrents that have audio and no video, each a `MusicAlbum` whose children are `Audio` items in disc and track order. Ask for them with `/Items?ParentId=<album>`, `AlbumIds` or `Ids`; `ParentId=<Music view>&IncludeItemTypes=Audio` lists the tracks of every cached album. Tracks carry `IndexNumber`, `ParentIndexNumber` (the disc), `Album`, `AlbumId`, `Artists`, `AlbumArtist` and, when known, `RunTimeTicks`.

Lists are built from torrent and file names (`Artist - Album (year)`, `CD1/01 - Title.mp3`) without reading any file. Tags are read when a track is played and are used in later answers until the server restarts.

`/Items?SearchTerm=…&IncludeItemTypes=MusicAlbum` (or `Audio`) searches the sources with category 3000 and answers one `MusicAlbum` per release, also when only `Audio` was asked for, because a release's tracks aren't known until it is opened. A movie search leaves out releases whose name says they are audio. A torrent is joined when its album is opened or one of its tracks is played.

| Request | Answer |
| --- | --- |
| `GET`/`POST /Items/:track/PlaybackInfo` | One `MediaSources` entry, its id the track's, with the file's real container and codec and `SupportsTranscoding: false` |
| `GET`/`HEAD /Audio/:track/stream`, `stream.<ext>` | The file as it is, with `Range`. Without `static=true`, an extension or `container` that isn't the file's answers 415 |
| `GET`/`HEAD /Audio/:track/universal` | The same. 415 when `container` (a list of `container\|codec\|codec`) excludes the file; no list takes anything |
| `GET`/`HEAD /Items/:id/Images/Primary` | `cover`, `folder`, `front` or the only image in the torrent (the track's folder first), else the picture embedded in a played track. JPEG, PNG, WebP or GIF by their bytes, else 404 |
| `GET /Artists`, `/Artists/AlbumArtists`, `/MusicGenres`, `/Genres`, `/Items/:id/InstantMix` | Empty lists. A list filtered by artist or genre is empty too |

`ImageTags` is set only for a picture known to exist, so an album that hasn't been opened since the server started has none.

Playback reports save each track's own position and play count, and a track never changes a film's state. Only audio of 10 minutes or more reports a resume position; `/UserItems/Resume?MediaTypes=Audio` lists what was left unfinished in cached albums. Albums and tracks can be favorites (`Filters=IsFavorite` with `IncludeItemTypes=MusicAlbum` or `Audio`) and marked played; marking an album marks its tracks. These marks are kept for Jellyfin apps and don't show on the web pages.

### Server discovery (not implemented)

Jellyfin apps find servers by broadcasting `who is JellyfinServer?` to UDP port 7359; each server replies to the sender with its address, id and name. Jellyfin uses no mDNS for this. magplay doesn't answer, so type the server's address into the app.

Notes for implementing it, taken from documentation and forum posts and not tested:

- The reply needs an address the TV can reach, so behind a reverse proxy or Docker NAT it needs a public URL setting.
- Docker: host networking (Linux) or macvlan should work. A published `7359/udp` on a bridge network is unreliable for broadcasts, and Docker Desktop shouldn't be counted on. For bridge setups, an optional Compose service on host networking could answer discovery alone with the public URL.
- MikroTik: an app on the internal network doesn't receive the broadcast. [`network=lan`](https://manual.mikrotik.com/docs/containers/apps/) gives it its own LAN address, which replaces the router's port redirects. RouterOS's mDNS repeater doesn't apply.
