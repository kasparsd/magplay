---
"@magplay/server": patch
---

Videos the server repackages start sooner on a slow connection, such as a phone on mobile data over WireGuard: less has to load before the first frame, and resuming in Safari no longer loads the beginning first. When the connection is slower than the video needs, the player says so and shows both speeds.
