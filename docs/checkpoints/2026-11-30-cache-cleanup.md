# Torrent cache cleanup

Checked on 2026-11-30, macOS on Apple Silicon, Node 24.21.0.

## Before

On current main, with a real engine and five cache folders of 3, 6, 2, 4 and 3 MiB (oldest first): lowering the limit from 20 to 5 MiB removed nothing until the next housekeeping pass, which deleted the four oldest at once and left the newest. A folder used every second for a simulated two hours still had the modification time of its first use, because the once-a-minute write was counted from the last use. A limit larger than the disk never deleted anything: an RB5009 had the default 50 GiB limit on a disk of about 28 GiB, after RouterOS `/app/cleanup` had removed its saved 5 GB limit with the rest of `/data`.

## After

- `npm test` 362 passed, `npm run test:peers` 4, `npm run test:e2e` 104; typecheck and lint clean.
- New engine tests: free-space eviction deletes the oldest folder only as far as the shortfall needs, with `statfs` mocked; continuous use moves the modification time; clearing deletes idle, seeding and unloaded folders and keeps a streamed one.
- In a browser against a local server with two 3 MB folders: Debug → Maintenance → Clear torrent cache armed on the first click, deleted both on the second, reported "Deleted 2 torrents, 6 MB" and logged `cache.evicted` twice and `torrent.cache.cleared`; no console errors.

Not run: a full disk, a router, or clearing while a real player streams.

## Snacks

Same day, after the above: `npm test` 362 passed and typecheck and lint clean. The browser suite ran 105 tests with one failure, a test helper that did not expect an earlier snack to still show; after fixing it, the settings and review files passed (28). In a browser at desktop and 375 px widths, an action button kept its size, and a success and a long error showed above the save bar.

## Review fixes

A product and developer review of the first version reproduced these: Clear and free-space eviction could delete a torrent being watched, because players often hold no stream open; a shortage eviction couldn't meet removed every cache folder, metadata included; opening a torrent during its deletion left it broken; and one undeletable folder blocked all eviction. From reading the code it also found that eviction stopped at the same free space at which conversions are stopped. The behaviour in [eviction](../resources.md#torrent-cache-eviction) is the result, with an engine test for each. Writing those tests found that WebTorrent throws from a callback when a torrent is destroyed while it reads file modification times, so a load now finishes that and the metadata write before it returns.
