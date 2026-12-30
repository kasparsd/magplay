# magdex-server

A small DHT indexer with a Torznab API. It finds torrents on the BitTorrent DHT and answers searches from one SQLite file, in one process. It works with anything that reads Torznab. It is a thin server over the [`magdex`](../../packages/magdex/README.md) library, which magplay can also run by itself.

It needs Node 24 or newer and no npm packages.

It stores names, sizes and seeder counts, and the words of file names; never file contents. There is no login and no bundled UI: keep it on a trusted network.

## Run

```yaml
services:
  magdex:
    image: ghcr.io/kasparsd/magdex-server:edge
    restart: unless-stopped
    ports: ["3333:3333"]
    volumes: [magdex_data:/data]
    mem_limit: 256m
volumes:
  magdex_data:
```

The image is built for `linux/arm64` and `linux/amd64`. `edge` follows `main`; releases carry magplay's version, such as `0.10.0`. From a checkout, build it at the repository root with `docker build -t magdex-server -f apps/magdex/Dockerfile .`.

In magplay, set the Torznab URL to `http://<host>:3333/torznab/api`. Crawling needs outgoing UDP and TCP, and no open port.

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `3333` | Port of the HTTP API |
| `HOST` | `0.0.0.0` | Address it listens on |
| `DATA_DIR` | `data` (`/data` in the image) | Where `index.db` is kept |
| `CACHE_MB` | `8` | SQLite's page cache |
| `CRAWL` | `true` | `false` only serves searches |
| `CRAWL_PACKETS_PER_SECOND` | `150` | Limit on outgoing DHT packets |
| `SAVE_INTERVAL_S` | `60` | How often new torrents are saved, up to `3600`. Longer writes less to the disk; they can't be searched until then, and a crash loses them |

## API

- `GET /torznab/api?t=caps|search|tvsearch|movie|music|book` with `q`, `cat`, `limit` (max 100), `offset`, and `season`/`ep` for `tvsearch`. IMDb and TMDB ids are not supported and find nothing.
- `GET /api/torrents?q=&cat=&sort=seeders|added&limit=&offset=` returns `{ items, hasMore }`.
- `GET /api/torrents/{infoHash}`, `GET /api/status`, `GET /health`.

Every word must be in the torrent's name, or in the name and the path of one of its files together. Matches by name come first. Files are left out when more than 500 names match, and only video, audio, book, comic and disc image files count, up to 128 per torrent. Words like "the" and "of" are ignored for files. `S01` also finds `S01E02` and `1x02`.

The REST API also says what a torrent holds (`videos`, `largestVideo`, `subtitles`, `programs`; `null` when its file list was never seen). Torrents that only exist in BitTorrent v2 have `infoHashV2` and a `btmh` magnet, and no `infohash` in Torznab. Private torrents are not indexed.

## Import from BitMagnet

Rows must be sorted by date, because "newest first" is the order of insertion. Stop magdex while importing.

```bash
docker exec bitmagnet-postgres psql -q -U postgres -d bitmagnet -c "copy (select encode(t.info_hash,'hex'), t.size, coalesce(t.files_count,0), coalesce(c.content_type,''), coalesce(c.seeders,-1), coalesce(c.leechers,-1), extract(epoch from t.created_at)::bigint, t.name from torrents t join torrent_contents c using (info_hash) order by t.created_at) to stdout" | docker run --rm -i -v magdex_data:/data ghcr.io/kasparsd/magdex-server:edge import
```

Then add the file names, also with magdex stopped. BitMagnet only has them for torrents of up to its file limit (50 or 100). A torrent whose files magdex knows already is left alone, so running this again does no harm.

```bash
docker exec bitmagnet-postgres psql -q -U postgres -d bitmagnet -c "copy (select encode(info_hash,'hex'), coalesce(size,0), path from torrent_files) to stdout" | docker run --rm -i -v magdex_data:/data ghcr.io/kasparsd/magdex-server:edge import-files
```

Both imports write a lot. On a hard disk they can take hours; it is quicker to import on a computer with an SSD and copy `index.db` over. Leave out a memory limit, because it also limits the disk cache.

To fill the index inside magplay instead, stop magplay and run the same import against its data volume with `-e DATA_DIR=/data/magdex`.

## Develop

```bash
node apps/magdex/src/main.ts
```

Tests, types and lint run with the rest of the repository. `packages/magdex/src/tools/` has a search benchmark and a live crawl that prints counts.
