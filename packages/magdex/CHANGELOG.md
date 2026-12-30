# magdex

## 0.1.0

### Minor

- The built-in index and magdex-server also find torrents by the names of the video, music and book files inside them, and `S01` finds single episodes. BitMagnet's file names can be imported too. An `index.db` from an earlier build cannot be opened: delete it to start again, or import it again.

### Patch

- New videos named with a one-digit season, such as S1, are listed as series instead of films.
- Turning films and series off just as their titles start to load, or closing the index then, stops the download instead of finishing it first.
