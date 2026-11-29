---
"@magplay/server": patch
---

Fixed memory growing with every byte streamed, which could fill a small host's RAM and swap or get the container killed during playback or downloads.
