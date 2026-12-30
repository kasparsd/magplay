# Users

Each person has their own positions, history, favorites and preferences. There are no passwords: a user is a label, not a boundary. Anyone who reaches the server can pick, rename or delete any user, so it belongs on a trusted network. A server starts with one user, `magplay`, and a household with one user is never asked who is watching.

## Choosing a user

- **Web.** The face beside the Settings gear is a menu that switches users. With two or more, a browser that hasn't chosen is asked “Who's watching?” first. Settings → Users (`/settings#users`) has two groups: Your profile, with the selected user's name, avatar (picked in a popover) and watch history, and All users, to add and delete. Deleting takes their history and lists along and can't be undone.
- **Avatars** are drawn from the name (`apps/client/src/lib/avatar.ts`, ported from [talk](https://github.com/kasparsd/talk)): each name offers three animals, three robots and three pixel heads, and the user's `face` says which.
- **Jellyfin apps** list the users. Signing in picks one by name and ignores the password; an unknown name is refused. Avatars aren't sent to apps.
- **Sessions.** Signing in gives the browser a cookie, or the app its `AccessToken`: a random token of its own, of which the server keeps only a hash. Passwords can be added later without changing how anything sends it. With one user, a request without a session acts for that user; with more, state routes answer 401. Search and playback never need a user.

## What is stored

Everything is in `<CACHE_DIR>/magplay.db` ([`db.ts`](../apps/server/src/db.ts) has the schema), in WAL mode. Nothing refers to the torrent cache, so clearing it loses no one's state.

State is kept under two keys, because Jellyfin's copies under metadata-derived keys drifted apart and were lost on rename ([research](research/2026-12-29-jellyfin-user-data.md)):

- **File**, `(info_hash, file_index)`: what was played. It comes from the content, so it survives eviction and re-adding.
- **Work**: the film or episode that releases share, told from the name (`name:sintel:2010`, `name:show::s01e02`). Favorites, ratings and watched marks belong to it. Jellyfin apps also mark music, kept as `album:<info hash>` and `track:<info hash>:<file>`, which no film list includes.

| Table | Holds |
| --- | --- |
| `users`, `sessions` | name, face, Jellyfin configuration and policy (returned as saved; policy isn't enforced); token hashes per device |
| `files`, `works` | what a file is called and which work it is; enough about a work to list it again |
| `user_files`, `plays` | where each file was left; one row per viewing, continued when the same file is resumed within 30 minutes |
| `user_torrents` | what was removed from the home page |
| `user_works` | favorite, rating, like, hidden, watched by hand |
| `lists`, `list_items` | a watchlist and playlists, private unless marked public |
| `meta` | free key/value pairs about a user, or about a `subject` of theirs, like WordPress meta with one value per key |

Each action updates only its own columns, so a progress report can't undo a favorite. A work is watched when the later of a completed play and a mark set by hand says so.

## Limits

- Lists, ratings, hidden works and meta have API routes and no web screens.
- Works are told apart by name only; there is no matching to TMDb or IMDb, so differently named releases can count as different films.
- On the web, resuming is per file. Jellyfin apps resume a film at where any of its releases was left.
- Jellyfin's display-preference and configuration values are returned as saved; magplay acts on none of them.
- Exposing the server would need passwords, a session on media routes (players opening `.m3u` links send none), HTTPS, sign-in limits and a `Host` allowlist.
