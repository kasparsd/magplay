# magdex CLI: `fill` and `merge`

**Goal:** fill an index about ten times faster than the background crawl on a strong machine, then add the result to another index, such as the one on a NAS. Both are commands of `magdex-server`, which gets a proper CLI for them.

**Status:** designed, no code written. Nothing here is committed. Work in the worktree `.claude/worktrees/magdex-fill` (branch `magdex-fill`, cut from `origin/main` at b6c1542, `node_modules` present). Committing, pushing and touching the NAS each need the owner's go-ahead.

## Why

Measured 2026-12-30 on a Mac, against the real DHT, for 50 s each after 20 s of warm-up. Torrents in a copy of the 6.4M index were skipped and nothing was saved. Packets, lookups and the queues `CONNECT_QUEUE`, `HASH_QUEUE` and `SAMPLING` were scaled along with the connections.

| Connections | New torrents/min | With video | With seeders | Queries/min | CPU, one core | RSS |
| --- | --- | --- | --- | --- | --- | --- |
| 60 (today) | 95 | 55 | 52 | 4,234 | 10% | 65 MB |
| 200 | 278 | 163 | 158 | 12,815 | 13% | 147 MB |
| 600 | 989 | 598 | 582 | 43,420 | 38% | 198 MB |
| 60 again | 88 | 52 | 50 | 4,087 | 9% | 61 MB |

The crawler waits for the network, not the processor, so one process is enough and no parallel processes are needed. Not known yet: whether the pace holds for hours, with saving, and what it does to a home router.

## Decisions

- **The CLI belongs to `apps/magdex`, not magplay.** That image already runs one-off commands, and it works on magplay's own index by pointing it at that folder (`/data/magdex` on magplay's volume). magplay gets no command and no connection setting, so nobody leaves a router running at 600 connections by accident.
- **The work belongs to `packages/magdex`.** The app only parses arguments and prints. The library keeps reading no environment variables.
- **Structure follows `../pad-launch/src/cli`** (from the main checkout: `/Users/kaspars/Projects/pad-launch`; see `cli.ts`, `cli/program.ts`, `cli/runtime.ts`, `cli/progress.ts`, `cli/program.test.ts`), scaled down:
  - `main.ts` only sets `process.exitCode = await runCli(argv, processRuntime())`.
  - `cli/program.ts` has a list of command names, each loading its module on demand, so serving doesn't load the others.
  - `cli/runtime.ts` is the only place that touches `process`: env, streams, signals, version. Tests pass their own and run commands in-process.
  - One module per command in `cli/commands/`: `serve`, `fill`, `merge`, `import`.
  - Results go to stdout and progress to stderr. `--json` prints the result as JSON. A usage error exits 1 and points to `--help`; an error after work began doesn't.
- **No Commander.** `apps/magdex` has no npm packages and its image installs nothing. `parseArgs` from `node:util` is enough for four commands.
- **No arguments still serves**, so the image and existing setups keep working. `import` and `import-files` keep reading stdin.

## Commands

```text
magdex                                serve (default)
magdex fill [--connections 600] [--for 12h] [--data-dir <dir>] [--json]
magdex merge <index.db> [--data-dir <dir>] [--json]
magdex import | import-files          from stdin, as today
```

`--data-dir` overrides `DATA_DIR`. Add `"bin": { "magdex": "./src/main.ts" }` with a shebang, so `npx magdex fill` works in a checkout; update `package-lock.json` with it.

### `fill`

- `--connections` 1 to 2000. `--for` takes `90s`, `30m`, `12h` or `2d`; without it, it runs until Ctrl+C.
- The first Ctrl+C or SIGTERM saves what was found and exits 0. A second one ends it at once (register the handler with `once`).
- Running it again continues, because known torrents are skipped.
- Progress is one live line on a terminal and a line a minute otherwise: time, torrents added, pace, queries a minute.
- Result: seconds, torrents added, total in the index, blocked by the safety filter.

Library changes:

- `openMagdex({ connections = 60, bulk = false })`. `packetsPerSecond` defaults to 2.5 per connection, which is today's 150. An explicit value still wins.
- `startCrawler` derives its limits from `connections / 60`: `lookups` (40), `CONNECT_QUEUE` (200), `HASH_QUEUE` (200), `SAMPLING` (16). At 60 nothing may change.
- **Scale the memory of what was asked too.** `TRIED_HASHES` (100,000) would turn over in about five minutes at 20,000 lookups a minute, though it should last four hours, and `ASKED_NODES` (30,000) is what keeps us from asking a node again before its interval. The race was too short to show this. Measure the heap at 600 before choosing the numbers.
- The limits per address (`Hosts`, `PER_HOST`, `HOST_REST`) never scale. They are what makes this polite.
- `bulk` means: write at 2,000 waiting torrents or 5 minutes (`createWriter` gets a batch size; today `BATCH = 500` is fixed), let the WAL grow to 256 MB (`Store.bulk()`, which needs adding to the worker's `Method` list), and leave out `stalest`, so nothing is recounted. A crash loses up to 5 minutes; it can be found again.
- `fill` defaults to a 64 MB SQLite cache; `CACHE_MB` still wins.
- Don't call `optimize()` at the end: it rewrites both full-text indexes, and would make Ctrl+C take minutes on a large index.

### `merge`

Adds `<index.db>` to the index in the data dir. The target must not be open in another program, as for the imports: stop the server first. The source is only read.

- **Torrents the target lacks** are added with their dates, counts and file words. They get the highest ids, so they show up as newest. Accept that and say so in the README.
- **Torrents both have:** the more recent count wins (`checked`), never replacing a known number of seeders by an unknown one. A file list is filled in when the target has none. Nothing is deleted.
- **Films and series** are matched again by the target's own titles, as for any insert. The source's titles are ignored.
- It can be stopped and run again without harm: each batch is one transaction, and what was added is known the next time.
- Result: read, added, counts updated, file lists filled in.

**File words can be recovered.** `file_fts` is contentless with `detail=none`, so names can't be read back, but the words can, which is all a new index entry needs:

```sql
CREATE VIRTUAL TABLE temp.entries USING fts5vocab(main, file_fts, instance);
SELECT doc, group_concat(term, ' ') AS text FROM temp.entries GROUP BY doc;
```

`doc` is `torrent id * MAX_ENTRIES + n`, in order, so it joins with `SELECT … FROM torrents ORDER BY id` in one pass. Tried on a copy of the 6.4M index: it returned all 31,714,359 entries in 218 s on the Mac, the first after 77 s, with 186 MB of memory (64 MB of it SQLite's cache). SQLite sorts everything first; that sort spills to temporary files (`SQLITE_TMPDIR`), so leave `temp_store` at its default on this connection. A filled index is far smaller.

- Word order and repeats are lost, which `detail=none` doesn't store anyway.
- The text also holds the two private-use category characters. Strip them and pass the words through `#indexFiles` with the target's category. Don't pass them through `fileTexts`: it would add the name again and drop entries.
- Insert in ascending id order: FTS5 writes a segment whenever an id is lower than the one before.
- `updateCounts` stamps `checked` with the current time. A merge must keep the source's.
- Keep `#count` right: `Store` counts rows itself.

Opening the source:

- Open it `readOnly`. Without a `-wal` file next to it, add `?immutable=1`, so it works from a read-only mount. With one, open it normally, or its last writes would be missed.
- Refuse, with a clear message: a missing file, the same file as the target (compare real paths), and a schema version other than this version's (it can't be migrated read-only; say to open it once with this version).

## Docker

The image's `ENTRYPOINT` fixes `--max-old-space-size=96`, which may be too little for 600 connections. Move both V8 flags to `ENV NODE_OPTIONS`, so that `-e NODE_OPTIONS=--max-old-space-size=512` raises the limit for a fill. Check that serving still uses the same memory, and that the compile cache made during the build is still used.

## Todos

- [ ] CLI structure with `serve`, `import` and `import-files` moved over, behavior unchanged
- [ ] Crawler limits follow `connections`; at 60 they equal today's
- [ ] `bulk` in the writer, worker and `openMagdex`
- [ ] `fill`
- [ ] `merge` in the library (`merge.ts`, and a `Store` method for a batch), then the command
- [ ] Docker `NODE_OPTIONS`
- [ ] Tests, below
- [ ] Docs: `apps/magdex/README.md` (commands, filling on one machine and merging on another, magplay's index), `packages/magdex/README.md` (options), one line in `docs/plans/magdex.md`
- [ ] Release note: `npm run release -- note --minor -m "…"` (check the bump against [releases.md](../releases.md))
- [ ] Real runs, below; results in `docs/checkpoints/`
- [ ] Move the lasting decisions to `docs/architecture.md` and delete this plan

## Tests

- **CLI**, in-process: help and unknown commands, bad `--connections` and `--for`, no arguments serves, `--json` prints only JSON on stdout, a stop signal ends `fill` with exit 0 and what was found saved. Use the fake DHT of `packages/magdex/src/crawler-test-helpers.ts` where possible, never the real one.
- **Merge:** a torrent only the source has is found by its name, by a word of one of its files, by category and by seeders; both have it and either count is newer; unknown seeders don't replace known ones; a missing file list is filled in; merging twice adds nothing; the source is unchanged; `count()` is right; titles are matched; each refusal.
- **Merge with a WAL:** a source with unwritten changes in its `-wal` file is read completely.
- **Crawler:** more connections never means two at once to one address.
- Then the full unit tests, `npm run typecheck`, `npm run lint`, and `docker build -t magdex-server -f apps/magdex/Dockerfile .` with the checks from `.github/workflows/test.yml`. Run the unit tests before any browser tests, not together: both rebuild `dist`.

## Real runs

Only on the Mac, on new or copied indexes. There were 81 GB free on 2026-12-30.

1. A minute each at 60 and 600 with the finished command: 60 must match today's pace, and 600 should come near the table above.
2. An hour at 600 into a new index, saving for real. Record the pace every five minutes, memory, bytes written, and whether the connection stays usable. This answers what the race couldn't.
3. Merge that index into a copy of a large one. A 6.4M copy from 2026-12-29 was at `/private/tmp/claude-501/s/415972973310/scratchpad/finish/index.db`; clone it with `cp -c` and never write to the original. Record the time and check a few searches by file name.

## Not included

- Merging into an index that is in use.
- Several machines dividing the DHT between them. Only worth it if one connection turns out to be the limit.
- Any change to the NAS.
