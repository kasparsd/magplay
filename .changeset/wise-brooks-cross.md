---
"@magplay/server": patch
---

Files with chapters play in Safari, which used to load forever. When a browser rejects the converted stream the player now says so, and Stats marks each stall in the stage that caused it: download, conversion or browser.
