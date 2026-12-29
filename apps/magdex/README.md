# magdex-server

A small DHT indexer with a Torznab API. It finds torrents on the BitTorrent DHT and answers searches from one SQLite file, in one process. It works with anything that reads Torznab. It is a thin server over the [`magdex`](../../packages/magdex/README.md) library, which magplay can also run by itself.

It needs Node 24 or newer and no npm packages.

It stores names, sizes and seeder counts, never file contents. There is no login and no bundled UI: keep it on a trusted network.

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

## API

- `GET /torznab/api?t=caps|search|tvsearch|movie|music|book` with `q`, `cat`, `limit` (max 100), `offset`, and `season`/`ep` for `tvsearch`. IMDb and TMDB ids are not supported and find nothing.
- `GET /api/torrents?q=&cat=&sort=seeders|added&limit=&offset=` returns `{ items, hasMore }`.
- `GET /api/torrents/{infoHash}`, `GET /api/status`, `GET /health`.

Every word must be in the torrent's name. File names inside a torrent are not searched.

## Import from BitMagnet

Rows must be sorted by date, because "newest first" is the order of insertion. Stop magdex while importing.

```bash
docker exec bitmagnet-postgres psql -q -U postgres -d bitmagnet -c "copy (select encode(t.info_hash,'hex'), t.size, coalesce(t.files_count,0), coalesce(c.content_type,''), coalesce(c.seeders,-1), coalesce(c.leechers,-1), extract(epoch from t.created_at)::bigint, t.name from torrents t join torrent_contents c using (info_hash) order by t.created_at) to stdout" | docker run --rm -i -v magdex_data:/data ghcr.io/kasparsd/magdex-server:edge import
```

To fill the index inside magplay instead, stop magplay and run the same import against its data volume with `-e DATA_DIR=/data/magdex`.

## Develop

```bash
node apps/magdex/src/main.ts
```

Tests, types and lint run with the rest of the repository. `packages/magdex/src/tools/` has a search benchmark and a live crawl that prints counts.
