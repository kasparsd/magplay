---
"@magplay/server": patch
---

Pages now only load from the magplay server itself, and files from a torrent opened directly can no longer run scripts on the app's address. A reverse proxy that injects its own scripts or styles into pages will be blocked; see "Security headers" in docs/http-caching.md.
