---
"@magplay/server": patch
---

The built-in index saves new torrents once a minute instead of every 5 seconds, which writes about a third less to the disk. **Save interval** in Settings, or `MAGDEX_SAVE_INTERVAL_S`, changes it; for magdex-server it is `SAVE_INTERVAL_S`.
