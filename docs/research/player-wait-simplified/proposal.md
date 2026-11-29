# Simpler buffering view (proposal)

Planning input, 2026-11-29, with its [mock](mock.html). Implemented after a review that kept the design but changed the data behind it; [User interface](../../user-interface.md#playback-wait-explanations) owns the behavior, which differs from this study where measurements require it. Pin flow was dropped. A later [state mock](step-states.html) fixed the layout: three steps with their bars and values are always present, which replaced this study’s separate progress bar and left-out steps.

## What the viewer needs

Three answers, in this order: what is holding playback up, whether it is getting better, and what to do about it. Everything else is diagnostics.

## What is wrong today

- **The diagnosis can contradict the picture.** `explainPlayback()` reports “Waiting for torrent data” for any incomplete file with under a second buffered, before it looks at whether converted video is ready ahead. A phone screenshot showed that headline with 4 peers at 10.3 MB/s and Prepare “Ready”: if prepared video is waiting, the download is not the delay.
- **The dotted bar measures nothing.** It marks “completion unknown”, but reads as progress.
- **Rates can't be compared.** MB/s, “14% local”, “1.2× conversion” and “seconds buffered” are four units. None says whether a step is fast enough.
- **The diagram outweighs the answer.** Four nodes, selection state, an inspector and Follow are an inspection tool shown to someone who is waiting. The same facts are stated up to three times.

## Principles

The chain is serial, so playback waits on one step: the first one that can't supply video as fast as it is played. Name that step, show each step in the same unit (seconds of video per second, “× real time”), and draw progress only for something that finishes.

## Industry examples

From general product knowledge, not re-checked for this study:

- Consumer players (Netflix, YouTube) show a spinner, sometimes with a percentage, and keep measurements behind an explicit panel such as YouTube's “Stats for nerds” (connection speed, buffer health).
- Media servers (Plex, Jellyfin) describe the playback method and conversion speed in a separate info or dashboard view, and Plex words a stall as a verdict about the slow part (server or connection).
- Torrent streaming players (Stremio, Popcorn Time) show speed, peers and one buffering percentage.

The common shape is a short verdict, one measure of progress, and detail on request.

## Proposal

1. A headline naming the cause: “Download is too slow”, “Conversion is too slow”, “No one is sending this file”.
2. One evidence line comparing the measured rate with the needed one.
3. One determinate bar for what playback is waiting for, only where measured: the share of the next stretch of video that has downloaded, or seconds ready to play. No bar otherwise.
4. A thin three-step strip (Download, Convert, Browser), with only the culprit highlighted and absent steps left out. Not clickable. Hidden on a phone-sized stage.
5. Recovery actions, and Details for everything the inspector and Diagnostics hold today.

Pin flow, node selection, Follow current wait and the inspector go away.

## What it needs

| Item | Today | Needed |
| --- | --- | --- |
| Needed rate | Not computed | File size ÷ probed duration, an average; unknown when the duration is |
| Download as × real time | Torrent-wide rate | The same rate ÷ needed rate, labelled as torrent-wide when other files are active |
| Next stretch downloaded | File piece ranges as byte fractions | The server reports bytes held of the pieces the reader is waiting for. Mapping time to bytes by proportion is only an estimate, and misleads for variable bitrate |
| Diagnosis order | File completeness first | Ready converted video first, then source data, then conversion speed |
| “N of 10 s ready” | Buffered and published seconds | A target is a presentation choice; browsers don't expose their resume threshold |

## Open questions for the owner

- Drop Pin flow entirely, or keep a live version of this view as an opt-in during playback?
- Is the three-step strip worth its room on desktop, or are headline, evidence and bar enough everywhere?
