---
"@magplay/server": patch
---

The Docker Compose examples now send smaller network packets, so watching over WireGuard works without changing its settings when the browser connects straight to magplay. To get this in an existing setup, copy the `sysctls` and `networks` lines from the README's quick start. Behind a reverse proxy, set `MTU = 1280` on the WireGuard connection instead.
