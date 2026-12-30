---
"@magplay/server": patch
---

The built-in index finds new torrents several times faster, asking other people's nodes fewer questions for each one. It also opens one connection at a time to each address, with a short rest between, and gives up on those that don't answer after 2 seconds instead of 4.
