---
"@magplay/server": patch
---

Pages now only load from the magplay server itself (a reverse proxy that injects its own scripts or styles will be blocked), files from a torrent opened directly can no longer run scripts on the app's address, the keyboard shortcuts sheet is a native dialog, text follows the system text size, and links to other pages are prefetched on hover in browsers that support it.
