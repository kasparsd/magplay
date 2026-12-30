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
    name: magdex_data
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

## Commands

```text
magdex                                serve, the default
magdex fill [--connections 600] [--for 12h] [--json]
magdex merge <index.db> [--json]
magdex import | import-files          from stdin
```

`magdex <command> --help` explains each. From a checkout, run them with `npx magdex` after `npm install`; with Docker, put the command after the image's name. `--data-dir <dir>` is the folder of `index.db`, instead of `DATA_DIR`. Results go to stdout and progress to stderr.

Only one program may have an index open. Stop the server before you run any of them on its index.

### Fill an index quickly

Serving finds new torrents slowly, to stay out of the way. `fill` opens ten times as many connections, finds torrents about ten times faster and serves nothing.

```bash
npx magdex fill --data-dir filled --for 12h
```

Without `--for` it runs until Ctrl+C, which saves what was found; a second Ctrl+C stops it at once. Run it again to continue: torrents it knows are skipped. It saves in large batches, so a crash can lose the last five minutes. **Many connections can overload a home router:** if the network becomes slow, use a lower `--connections`. A computer that sleeps finds nothing; on a Mac, `caffeinate -i npx magdex fill …` keeps it awake.

The variables above also apply here: a `CRAWL_PACKETS_PER_SECOND` meant for serving slows a fill down, and the first line then says so.

In Docker, raise Node's heap limit for a fill, and stop it with time to save:

```bash
docker run -d --name magdex-fill -v magdex_filled:/data -e NODE_OPTIONS="--max-old-space-size=512 --max-semi-space-size=1" ghcr.io/kasparsd/magdex-server:edge fill
docker logs -f magdex-fill
docker stop -t 60 magdex-fill
docker cp magdex-fill:/data/. filled/
```

The last line copies the index out, for a merge elsewhere; `filled` must be new or empty. `docker start magdex-fill` continues the fill.

`NODE_OPTIONS` replaces both of the image's options (`--max-old-space-size=96 --max-semi-space-size=1`), so pass both. Leave out a memory limit, or set it well above the heap's.

### Merge it into another

Fill on a strong computer, then add the result to the index on a NAS. Stop the fill first, so that `index.db` is complete, and copy the file over. If there is an `index.db-wal` next to it, the fill was cut off: copy that too, into the same folder. Then, with the server stopped:

```bash
docker run --rm --init -v magdex_data:/data -v "$PWD/filled:/from:ro" ghcr.io/kasparsd/magdex-server:edge merge /from/index.db
```

- An image from before 0.11.0 has no `merge`: run `docker pull` first.
- There must be an index to add to. `there is no index to merge into` means that the volume or folder is another one than the server's.
- The other index is only read. With an `index.db-wal` next to it, its folder must be writable for user 1000: leave out `:ro`.
- Torrents that are new here are added with their dates and file words. They show up as the newest, because "newest first" is the order of insertion.
- For torrents in both, the more recent count of seeders is kept, and missing file names are filled in. Nothing is deleted.
- It first sorts the file words of the other index, which for millions of torrents takes minutes. That needs temporary disk space of about three times the size of its file; `SQLITE_TMPDIR` says where.
- Ctrl+C stops it, and running it again does no harm. In Docker that needs `--init`.
- Both must be from the same version of magdex. Open an older one once with this version to upgrade it.

### On magplay's own index

magplay's built-in index is the same file, in `magdex/` of its data folder. Stop magplay, and run any of these against its data volume with `-e DATA_DIR=/data/magdex`.

## API

- `GET /torznab/api?t=caps|search|tvsearch|movie|music|book` with `q`, `cat`, `limit` (max 100), `offset`, and `season`/`ep` for `tvsearch`. IMDb and TMDB ids are not supported and find nothing.
- `GET /api/torrents?q=&cat=&sort=seeders|added&limit=&offset=` returns `{ items, hasMore }`.
- `GET /api/torrents/{infoHash}`, `GET /api/status`, `GET /health`.

Every word must be in the torrent's name, or in the name and the path of one of its files together. Matches by name come first. Files are left out when more than 500 names match, and only video, audio, book, comic and disc image files count, up to 128 per torrent. Words like "the" and "of" are ignored for files. `S01` also finds `S01E02` and `1x02`.

The REST API also says what a torrent holds (`videos`, `largestVideo`, `subtitles`, `programs`; `null` when its file list was never seen). Torrents that only exist in BitTorrent v2 have `infoHashV2` and a `btmh` magnet, and no `infohash` in Torznab. Private torrents are not indexed.

## Import from BitMagnet

Rows must be sorted by date, because "newest first" is the order of insertion. Stop magdex while importing.

```bash
docker exec bitmagnet-postgres psql -q -U postgres -d bitmagnet -c "copy (select encode(t.info_hash,'hex'), t.size, coalesce(t.files_count,0), coalesce(c.content_type,''), coalesce(c.seeders,-1), coalesce(c.leechers,-1), extract(epoch from t.created_at)::bigint, t.name from torrents t join torrent_contents c using (info_hash) order by t.created_at) to stdout" | docker run --rm -i --init -v magdex_data:/data ghcr.io/kasparsd/magdex-server:edge import
```

Then add the file names, also with magdex stopped. BitMagnet only has them for torrents of up to its file limit (50 or 100). A torrent whose files magdex knows already is left alone, so running this again does no harm.

```bash
docker exec bitmagnet-postgres psql -q -U postgres -d bitmagnet -c "copy (select encode(info_hash,'hex'), coalesce(size,0), path from torrent_files) to stdout" | docker run --rm -i --init -v magdex_data:/data ghcr.io/kasparsd/magdex-server:edge import-files
```

Both imports write a lot. On a hard disk they can take hours; it is quicker to import on a computer with an SSD and copy `index.db` over. Leave out a memory limit, because it also limits the disk cache.

## Develop

```bash
node apps/magdex/src/main.ts
```

`src/cli/` has one module per command in `commands/`. Only `runtime.ts` touches the process, so the tests run commands in-process.

Tests, types and lint run with the rest of the repository. `packages/magdex/src/tools/` has a search benchmark and a live crawl that prints counts.
