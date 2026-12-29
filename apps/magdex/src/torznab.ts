// XML for the Torznab API, and the formats it shares with the REST API: magnets and dates.

import type { Torrent } from 'magdex'

/** BitMagnet's category tree, which is also every id the classifier emits. */
export const CATEGORIES = new Map([
  [2000, 'Movies'],
  [2030, 'Movies/SD'],
  [2040, 'Movies/HD'],
  [2045, 'Movies/UHD'],
  [2060, 'Movies/3D'],
  [3000, 'Audio'],
  [3030, 'Audio/Audiobook'],
  [4000, 'PC'],
  [4050, 'PC/Games'],
  [5000, 'TV'],
  [5030, 'TV/SD'],
  [5040, 'TV/HD'],
  [5045, 'TV/UHD'],
  [6000, 'XXX'],
  [6070, 'XXX/Other'],
  [7000, 'Books'],
  [7020, 'Books/EBook'],
  [7030, 'Books/Comics'],
  [8000, 'Other'],
])

const HEADER = '<?xml version="1.0" encoding="UTF-8"?>'

const groupOf = (id: number): number => id - id % 1000

export function caps (): string {
  const ids = [...CATEGORIES.keys()]
  const categories = ids.filter(id => id === groupOf(id)).map(group => {
    const subs = ids.filter(id => id !== group && groupOf(id) === group)
      .map(id => `<subcat id="${id}" name="${CATEGORIES.get(id)}"/>`)
    return `<category id="${group}" name="${CATEGORIES.get(group)}">${subs.join('')}</category>\n`
  })
  return `${HEADER}
<caps>
<server title="magdex"/>
<limits max="100" default="100"/>
<searching>
<search available="yes" supportedParams="q"/>
<tv-search available="yes" supportedParams="q,season,ep"/>
<movie-search available="yes" supportedParams="q"/>
<music-search available="yes" supportedParams="q"/>
<audio-search available="no"/>
<book-search available="yes" supportedParams="q"/>
</searching>
<categories>
${categories.join('')}</categories>
</caps>
`
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\t': ' ', '\n': ' ', '\r': ' ' }

/** Escapes text for an element or a double-quoted attribute and drops what XML 1.0 can't hold. */
export const escape = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[&<>"\x00-\x1f\ufffe\uffff]|\p{Surrogate}/gu, c => ENTITIES[c] ?? '')

export const error = (code: number, description: string): string =>
  `${HEADER}<error code="${code}" description="${escape(description)}"/>`

/** The search results. No <newznab:response>: the total number of matches is not known. */
export function feed (items: readonly Torrent[]): string {
  return `${HEADER}
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
<channel>
<title>magdex</title>
<description>magdex</description>
${items.map(item).join('')}</channel>
</rss>
`
}

const attr = (name: string, value: string | number): string =>
  `<torznab:attr name="${name}" value="${escape(String(value))}"/>`

function item (t: Torrent): string {
  const link = escape(magnet(t))
  let title = escape(t.name)
  // Clients drop untitled items.
  if (/^\p{White_Space}*$/u.test(title)) title = t.hash
  const group = groupOf(t.category)
  return `<item><title>${title}</title><guid isPermaLink="false">${t.hashV2 ?? t.hash}</guid>` +
    `<pubDate>${rfc2822(t.added)}</pubDate><size>${t.size}</size>` +
    `<enclosure url="${link}" length="${t.size}" type="application/x-bittorrent;x-scheme-handler/magnet"/>` +
    // Clients take this for a v1 hash.
    (t.hashV2 ? '' : attr('infohash', t.hash)) +
    attr('magneturl', magnet(t)) +
    attr('category', t.category) +
    (group === t.category ? '' : attr('category', group)) +
    attr('size', t.size) +
    attr('files', t.files) +
    (t.swarm ? attr('seeders', t.swarm.seeders) + attr('leechers', t.swarm.leechers) + attr('peers', t.swarm.seeders + t.swarm.leechers) : '') +
    '</item>\n'
}

/** A magnet link without trackers. */
export function magnet (t: Torrent): string {
  // encodeURIComponent throws on a lone surrogate and leaves !'()* as they are.
  const name = encodeURIComponent(t.name.replace(/\p{Surrogate}/gu, '\ufffd'))
    .replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  // A v2 hash is a multihash: 12 is SHA-256, 20 its length.
  const topic = t.hashV2 ? `btmh:1220${t.hashV2}` : `btih:${t.hash}`
  return `magnet:?xt=urn:${topic}&dn=${name}&xl=${t.size}`
}

export const rfc2822 = (unix: number): string => new Date(unix * 1000).toUTCString().replace('GMT', '+0000')

export const iso8601 = (unix: number): string => new Date(unix * 1000).toISOString().replace('.000Z', 'Z')
