---
"@magplay/server": minor
---

The data of old torrents is now also deleted to keep disk space free, so a cache limit larger than the disk is safe. The minimum free space (MIN_FREE_GB) rises from 0.25 GB to 1 GB, and eviction keeps up to 1 GB more than that free: if your disk has less, cached downloads are deleted as soon as you upgrade, so set it lower first to keep them. Deleted torrents stay under Recently opened and download again when played; torrents used in the last two minutes are never deleted. Settings → Debug has a new Clear torrent cache button that keeps your settings, and a torrent watched for a long time no longer counts as older than it is.
