---
"@magplay/server": patch
---

Fix seeking while video is being converted, which could wait forever, and play MPEG-TS files with AAC audio. Converted streams no longer carry the file's title, and transcoded video is a little smaller.
