# title-matcher

Tells which film or series a release name is: `Матрица.1999.BDRip.1080p` is *The Matrix*. It works offline with a small neural network (593 numbers) and has no dependencies. Node 24 or newer.

```ts
import { matchTitle, titleKeys } from 'title-matcher'

for (const { key, kind } of titleKeys(title, original, aliases)) save(key, { id, type, year, runtime, votes, kind })
const id = matchTitle('The.Matrix.1999.1080p.BluRay.x264', sizeInBytes, key => find(key)) // null when it's none of them
```

- You keep the titles, in memory or in a database. Every run of words in the name that is a known title is a candidate, and the network picks one or none by its place in the name, the year, season marks, the size and how well known it is.
- `readImdb(files, year)` reads IMDb's `title.basics`, `title.ratings` and `title.akas` side by side while they download, holding one title at a time. It keeps the 424,000 films and series with enough votes. The [files](https://developer.imdb.com/non-commercial-datasets/) are for personal, non-commercial use and may not be passed on, so everyone fetches their own.
- `statedId` finds an IMDb id in a name.

`src/tools/train.ts` trains the network and reports how well it does; [the checkpoint](../../docs/checkpoints/2026-12-29-explore-from-magdex.md) has the results.
