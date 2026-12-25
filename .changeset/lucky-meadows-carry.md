---
"@magplay/server": patch
---

magplay now also connects to peers over uTP, so it can reach peers that don't accept TCP. Publish both TCP and UDP for the torrent port, as the Compose examples already do.
