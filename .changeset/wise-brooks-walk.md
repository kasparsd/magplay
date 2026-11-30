---
"@magplay/server": minor
---

Old torrents are now also deleted while the cache's disk has less than the minimum free space, so a cache limit larger than the disk no longer fills it. The default minimum (MIN_FREE_GB) rises from 0.25 GB to 1 GB; set it lower to keep the old reserve. Settings → Debug has a new Clear torrent cache button that keeps your settings, and a torrent watched for a long time no longer counts as older than it is.
