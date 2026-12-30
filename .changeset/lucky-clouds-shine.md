---
"@magplay/server": patch
---

The Docker images no longer keep the processor busy while idle on hosts with plenty of memory. If you set `NODE_OPTIONS` yourself, add `--max-semi-space-size=8` to it. An idle server in a small container uses about 15 MB more.
