# Playback over a slow link

Reported: a 4K 48 fps HEVC video on an iPhone, on 5G through WireGuard, sat at “Loading into the browser · 0 s ready” with 106 s prepared on the server.

## Measurement

Test server and a “phone” network namespace joined by a WireGuard tunnel (wireguard-go), the server's side shaped to 12 Mbit/s with `tbf` and no added delay or loss. The file is synthetic: 3840×2160, 48 fps, HEVC with 5.2 s between keyframes, AAC 5.1, 16.4 Mbit/s, fully cached. `curl` requested what native HLS asks for, in order.

| | Before | After |
| --- | --- | --- |
| Page, probe (cached), decision, playlist and init together | about 0.2 s | not compared |
| First segment, from the start | 21.4 MB, 15.6 s | 10.8 MB, 7.9 s |
| Resume at 100 s, until its segment arrived | 31.5 s (segment 0 first) | 8.0 s |
| ffmpeg runs for that resume | not counted | 1 |
| Delivery reported by the status poll | none | 1.37–1.38 MB/s; `curl` measured 1.37 |

The server was never the wait. Changes: segments of at least 4 s instead of 6 s, `EXT-X-START` for a session that starts part-way, and the delivery rate with its “Connection is too slow” verdict ([architecture](../architecture.md#hls-streaming)).

## Tunnel MTU

With the link at 30 Mbit/s, dropping WireGuard packets over 1400 bytes left `/health` at 2 ms while the speed test and a 54 KB script received nothing. A tunnel MTU of 1280 restored full speed (3.4 MB/s) on the same path. The same setup without drops, only fragmented by a 1400-byte path, ran at full speed.

Lowering the MTU on one end is enough, because each end tells the other the largest TCP segment it accepts. The Compose examples therefore set the container network to 1280, with MTU probing as a fallback for smaller paths. The README quick start (with the `magplay-core:edge` image), over the same broken tunnel:

| Compose file | Speed test |
| --- | --- |
| Before | nothing received |
| `net.ipv4.tcp_mtu_probing: "1"` only | first byte after 6.5 s |
| With the 1280 network as well | first byte after 4 ms, 3.4 MB/s |

A reverse proxy ends the browser's connection itself, so these settings don't reach it, and a container that shares Gluetun's network doesn't get them.

## Not checked

- The reported server and phone: the address is private, so which of the two causes applied there is unknown.
- Safari itself, including whether it follows `EXT-X-START`. The seek after `loadedmetadata` remains as a fallback.
- Latency and packet loss, which mobile data has and this link did not.
- A link slower than the file's bitrate still can't play it without stalling; a lower quality on demand is a [roadmap](../roadmap.md) decision.
