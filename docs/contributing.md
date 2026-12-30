# Contributing

## Memory in busy code

This is for code that runs per packet, per chunk or per row, all day: the magdex crawler, the torrent engine's reads, the remuxer. Elsewhere, write the plain version.

There are two different problems, with different fixes.

**Held memory** is still referenced, so no collection can free it, and it grows until something breaks. Look for it first.

- Don't attach to a promise that outlives the item. `Promise.race([chunk, cancelled])` in a loop adds a reaction to `cancelled` each time, and on Node 24 that kept every chunk a stream had sent ([checkpoint](checkpoints/2026-11-29-stream-memory.md)). The same goes for listeners on a long-lived `AbortSignal`: remove them when the item is done.
- Bound every queue, map and cache, and say what happens when it is full.
- `subarray()` keeps its whole parent buffer alive. That is what you want within one message; copy the bytes if they outlive it.

**Garbage** is short-lived objects that nothing references. V8 clears it cheaply, but a steady stream of it has two costs: the clearing itself, and the area for new objects growing to fit. That growth, against our heap limit, once kept two cores of a NAS busy with a nearly empty heap ([why](resources.md#container-memory)). The limits in `NODE_OPTIONS` prevent that, so reducing garbage is an optimization, not a fix for it. Calling `gc()` ourselves only adds collections.

To make less of it:

- **Read in place.** Walk a buffer by index and create a view only for the value you return. A generator that yields a `[key, value]` pair for every field allocates for the fields you skip too.
- **Compare bytes, not strings.** `buffer.toString() === 'id'` makes a string to throw away.
- **Build a repeated message once.** If only an id and a hash change, copy a template and overwrite those bytes. Don't reuse one buffer for asynchronous sends unless each has finished with it.
- **Keep numbers as numbers.** An IPv4 address and port fit in one number, and a comparison of numbers needs no string.
- **Share timers.** One timer that checks a queue of deadlines replaces a timer, a closure and a promise per item.
- **Leave object pools for last.** They turn garbage into held memory and make reuse bugs possible.

The first three, tried on the crawler's message code, cut what it allocates per packet from 27.7 to 16.6 KB with identical results. Its CPU use didn't measurably change ([checkpoint](checkpoints/2026-12-30-young-heap.md#what-the-crawler-allocates)).

### Measure first

- **Is it held or garbage?** Compare `heapUsed` and `arrayBuffers` after a collection, over time. Growing means held.
- **Is collection the cost?** `node --trace-gc` prints each one. `Scavenge` lines are the cheap kind; many `Mark-Compact` lines a second with a small heap mean a limit is set wrong, not that the code is.
- **Which lines allocate?** Use the inspector's `HeapProfiler.startSampling` with `includeObjectsCollectedByMinorGC` and `includeObjectsCollectedByMajorGC` set to true. Without them it shows only what is still held.
- Report the result per unit of work (KB per packet), since traffic differs between runs, and check that the output is unchanged.
