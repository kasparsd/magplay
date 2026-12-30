// What the search box treats as a torrent address rather than a title.

const HEX_HASH = /^[a-f0-9]{40}$/i
// Base32 needs a digit, so a long word isn't taken for a hash. About one real hash in a thousand has none.
const BASE32_HASH = /^(?=.*[2-7])[a-z2-7]{32}$/i

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
const BTIH = /btih:([a-f0-9]{40}|[a-z2-7]{32})(?![a-z0-9])/i

/** A magnet link's BitTorrent v1 info hash as 40 lowercase hex characters, or null when it has none. */
export function magnetInfoHash (magnet: string): string | null {
  const hash = BTIH.exec(magnet)?.[1]?.toLowerCase()
  if (!hash) return null
  if (hash.length === 40) return hash
  let bits = 0n
  for (const char of hash) bits = bits << 5n | BigInt(BASE32.indexOf(char))
  return bits.toString(16).padStart(40, '0')
}

/**
 * The magnet link a query stands for: a magnet link as typed, or one made from a bare BitTorrent v1 info hash.
 * Null when the query is a title to search for. A magnet link is not validated here.
 */
export function asMagnet (query: string): string | null {
  const q = query.trim()
  if (/^magnet:/i.test(q)) return q
  return HEX_HASH.test(q) || BASE32_HASH.test(q) ? `magnet:?xt=urn:btih:${q.toLowerCase()}` : null
}
