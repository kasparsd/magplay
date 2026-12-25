# uTP with TCP dialled first

Loopback, one seeder and one downloader, 1 MiB.

| Seeder | Downloader | Time to finish |
| --- | --- | --- |
| TCP only | uTP off (before) | 0.1 s |
| TCP only | uTP on, WebTorrent's order | 41.8 s |
| TCP only | uTP on, patched | 0.3–0.7 s in the images |
| uTP only | uTP on, patched | 1.1–1.3 s in the images |

The first two rows ran on macOS arm64, the last two in `magplay-core` on linux/arm64 and, emulated, linux/amd64. With the linux-x64 prebuild that `utp-native` 2.5.3 ships, the amd64 image segfaulted on the first uTP connection; compiled in the image it did not.

Not checked: public swarms, long-running stability of `utp-native`, amd64 on real hardware, memory under many uTP peers, and whether the DHT on a random port finds fewer peers behind NAT.
