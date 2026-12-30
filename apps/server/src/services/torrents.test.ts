import assert from 'node:assert/strict'
import test from 'node:test'
import { LinkExpired } from '@magplay/indexers'
import type { TorrentEngine } from '@magplay/torrent-engine'
import { addTorrent } from './torrents.ts'

// Links live in memory, so after a restart every one of them has expired
const search = { linkFor: (): string => { throw new LinkExpired('This search result has expired. Search again.') } }
const engine = { info: (id: string) => Promise.resolve({ infoHash: id }) } as unknown as TorrentEngine
const ih = 'a'.repeat(40)
const magnet = `magnet:?xt=urn:btih:${'b'.repeat(40)}`

test('an info hash or magnet adds without its expired link; magnet comes first', async () => {
  assert.equal((await addTorrent(engine, search, { infoHash: ih, linkId: 'old' })).infoHash, ih)
  assert.equal((await addTorrent(engine, search, { magnet, infoHash: ih, linkId: 'old' })).infoHash, magnet)
})

test('a link alone still reports that it expired, and nothing at all is a bad request', async () => {
  await assert.rejects(addTorrent(engine, search, { linkId: 'old' }), LinkExpired)
  await assert.rejects(addTorrent(engine, search, {}), { status: 400 })
})
