// Adding torrents from the pages: an info hash, a magnet, or a search result's private download link.
import { resolveLink } from '@magplay/indexers'
import type { Search } from '@magplay/indexers'
import type { TorrentEngine } from '@magplay/torrent-engine'
import type { AddTorrentRequest, TorrentInfo } from '@magplay/api-contract'
import { HttpError } from '../http/errors.ts'

export async function addTorrent (engine: TorrentEngine, search: Pick<Search, 'linkFor'>, { infoHash, magnet, linkId }: AddTorrentRequest): Promise<TorrentInfo> {
  // Links are only remembered until a restart, so one is looked up only when it's all there is
  const id = magnet || infoHash || (linkId && await resolveLink(search.linkFor(linkId)))
  if (!id) throw new HttpError(400, 'Send infoHash, magnet or linkId')
  return engine.info(id)
}
