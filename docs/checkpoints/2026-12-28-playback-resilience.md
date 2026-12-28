# Playback resilience

Follow-ups from a lagging 4K playback on a NAS: a 65 GB file under a 50 GB cache limit, one slow disk in the array, 1–3 MB/s from the swarm where about 6 MB/s was needed.

Changed: a torrent larger than the limit is kept while newest; reads end with an error when their torrent is destroyed; read stalls and transfer summaries are logged; critical pieces and one piece of read-ahead for tagged reads; bounded faststart check and a keyframe index read that waits while data arrives; matching peer port in Compose; 410 for a closed HLS session; a missing VAAPI device is no longer probed or warned about.

Unit tests cover eviction, the stalled and ended read, the index read timeout and encoder detection.

**Not measured:** whether critical pieces and read-ahead reduce stalls on a real swarm and disk. Compare `torrent.read.stalled` counts before drawing a conclusion. The disk-error path was tested by closing the engine, not by failing a disk write.
