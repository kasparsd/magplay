# Disk reads while uploading

`tools/scripts/measure-upload-reads.mjs` on a QNAP (quad Cortex-A72, HDD RAID5 with SSD cache), in a container limited to 768 MiB: a 1 GiB file with 4 MiB pieces, peers over loopback each taking 512 KiB/s and wanting different pieces, for 60 s.

| Peers | Cached pieces | Sent | Read from the file |
| --- | --- | --- | --- |
| 8 | 3 | 238 MB | 3928 MB (16×) |
| 8 | 0 | 238 MB | 238 MB (1×) |
| 2 | 3 | 61 MB | 972 MB (16×) |
| 2 | 0 | 61 MB | 61 MB (1×) |

Most of those reads came from the page cache. The host's counter for the SSD, over each 8-peer run including its setup: 2158 and 2213 MB with 3 pieces cached, 1424 and 1492 MB with none. Each HDD: 80–89 MB against 37–67 MB, with 22 MB in an idle minute.

Not measured: a real swarm, or playback stalls with the cache off.
