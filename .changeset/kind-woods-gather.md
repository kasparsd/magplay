---
"magdex": minor
"magdex-server": minor
---

`magdex-server` has commands: `fill` finds torrents about ten times faster than serving does, on a computer with a connection to spare, and `merge` adds one index to another, such as the one on a NAS. Without a command it still serves. In its image, Node's memory flags are now in `NODE_OPTIONS`, so a container that sets that variable must include them.
