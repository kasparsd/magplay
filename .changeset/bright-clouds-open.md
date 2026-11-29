---
"@magplay/server": minor
---

On servers without ffmpeg (`magplay-core`), the server now converts AC3/E-AC3/DTS audio and repackages MKV by default. Settings → Playback → "Convert on this device" (experimental, off by default) lets a browser do it itself instead; if that fails, the player offers "Convert on the server".
