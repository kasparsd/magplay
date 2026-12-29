# Explore from magdex

Explore shows films and series with genres, years and ratings. It gets them from BitMagnet, which matches every torrent to TMDB. The goal is the same page from the built-in index, so BitMagnet and its 42 GB database can go.

## Design

- **Titles are a table of their own.** One row per film or series, its id the number of its IMDb id: titles, year, rating, runtime and its genres and resolutions as bit masks. The row also keeps the most seeders and the newest torrent of its releases, so a page of titles is one range of a covering index, and the filters and their counts are a scan of that index (about 130,000 small entries).
- **Links both ways.** `torrents.title` says what a torrent is; `title_torrents` lists a title's releases with their seeders. Adding an index on a column of `torrents` would read the whole table on opening, which the upgrade rules don't allow.
- **Matching is its own package**, `packages/title-matcher`: it takes a release name and a lookup of known titles and says which one it is. It knows nothing of torrents, SQLite or magplay. magdex keeps the titles and their links.
- **Matching is local.** Every run of words in a name that is a known title is a candidate, found by its key: lowercase, without accents, spaces or punctuation. Then the best one, or none, is picked by its place in the name, the year, season marks and how well known it is. A new torrent costs index lookups and no network.
- **No TMDB** (the owner's decision): no key, no lookups, and titles are identified by IMDb id. Of BitMagnet's matched films and series torrents, 98.5% have a title with an IMDb id, so its matches carry over.
- **Titles come from IMDb's free data files**, which need no key and are refreshed daily: names, translated names, year, runtime, genres, rating and votes. The server downloads them now and then; the browser never loads anything from another site, which is also why Explore has no posters, on purpose. The files have no descriptions, so Explore loses those. They are for personal, non-commercial use and may not be redistributed, so each installation fetches its own and they are never part of the image or the repository.
- **Not built in CI**: a list made there would have to be published to reach anyone, which IMDb's terms don't allow. The server streams the files (770 MB, 17 seconds of reading on the Mac) every 30 days, on a thread of its own and without writing them to disk. The model doesn't need regular training: it learns how names are built, not which films exist.
- **BitMagnet's matches** only trained the model. Nothing of them is needed at run time.
- **A stated IMDb id wins** over the model.

## Picking a match: rules or a small model

BitMagnet's matches are plentiful but were made by rules, so agreement with them isn't accuracy. The test list is 1,854 torrents that state one IMDb id in their name or files; no training uses them, and the id is hidden from the model.

| | Found | Correct when matched |
| --- | --- | --- |
| BitMagnet | 81.9% | 99.2% |
| Title before the year or first mark | 81.8% | 99.3% |
| Rules over all candidates | 87.2% | 99.1% |
| Small network, TMDB's titles | 86.1% | 99.4% |
| Small network, IMDb's titles and translated names | 91.7% | 99.9% |

With the right title hidden, it picks another for 4.0% of releases. Of music, software and books, it takes 0.9% for a film.

IMDb lists 13 million titles. Those with 25 votes (10 when from this year or last, 100 for shorts) are 424,000 and hold nearly every torrent BitMagnet matched.

### Without TMDB's or IMDb's data

A side experiment on 2026-12-29 asked whether a title list and a model could be distributed freely. It trained the same network on generated names: real release layouts with Wikidata's titles put in. Found / correct at the same threshold; the last two columns take BitMagnet's matches as the truth, so they are approximate.

| Titles | Weights | Known IMDb id | Ordinary releases | From 2025 on | Not a film, but matched |
| --- | --- | --- | --- | --- | --- |
| IMDb | current | 91.7 / 99.9 | 96.7 / 99.0 | 95.7 / 98.5 | 1.0% |
| IMDb | from Wikidata | 93.4 / 99.5 | 96.3 / 98.7 | 95.8 / 98.0 | 2.6% |
| Wikidata | from Wikidata | 89.5 / 99.2 | 89.1 / 97.2 | 82.6 / 96.2 | 1.8% |

**Decision (owner): IMDb's files stay the source.** Wikidata's list is clearly weaker for new and little-known titles. The current weights were trained on BitMagnet's TMDB-based matches and IMDb's files, and nobody has checked what those terms mean for weights. If that becomes a concern, weights trained this way do about as well, with more false matches.

## Todo

- [x] Save BitMagnet's titles, genres and ids
- [x] Save BitMagnet's matches
- [x] Rules or model: the model, trained on them
- [x] Titles from IMDb's files, identified by IMDb id; train and test the model again with them
- [x] Schema step, fetching titles, matching of new and old torrents
- [x] Browse, counts, title page and latest in `magdex`
- [x] Explore in magplay uses the built-in index whenever it is on, else BitMagnet
- [x] Compare with BitMagnet's matches on the real index: [checkpoint](../checkpoints/2026-12-29-explore-from-magdex.md)
- [x] A setting to turn the titles off, and one for how often to download them (weekly, monthly, every 3 months)
- [ ] Run it on the NAS, then remove BitMagnet (owner confirms)
