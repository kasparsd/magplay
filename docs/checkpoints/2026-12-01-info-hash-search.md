# Searching by info hash

The behavior is described in [the user interface doc](../user-interface.md). The rule lives in `packages/release-info/src/magnet.ts`, so the page and the server agree on what is a title.

Checked locally: `npm run typecheck`, `npm run lint`, the unit tests for the apps and the `release-info`, `torrent-engine`, `indexers` and `api-contract` packages, and the `magnet-search` and `pages` browser tests. The full `npm run test:all` was not run, and the Docker image was not built.
