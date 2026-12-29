// Which film or episode a release is, told from its name. Releases with the same answer share favorites and ratings.

export interface Release { id: string, label: string, size: number | null, infoHash: string | null, magnet: string | null, linkId: string | null }
export interface Work { work: string, name: string, year: number | null, releases: Release[] }

/** "Big.Buck.Bunny.2008.1080p.x264" → Big Buck Bunny, 2008. */
export function parseTitle (title: string): { name: string, year: number | null } {
  const text = title.replace(/[._]+/g, ' ')
  const cut = /[\s([]+(?:((?:19|20)\d\d)\b|(?:2160|1080|720|480)[pi]\b|(?:web-?dl|webrip|bluray|hdtv)\b)/i.exec(text)
  return { name: (cut ? text.slice(0, cut.index) : text).trim() || title, year: cut?.[1] ? Number(cut[1]) : null }
}

export const workKey = (name: string, year: number | null): string => `name:${name.toLowerCase()}:${year ?? ''}`

/** The work of one file of a torrent: an episode where the file is numbered, else the torrent's film. */
export function fileWork (torrentName: string, season: number | null, episode: number | null): { work: string, name: string, year: number | null } {
  const title = parseTitle(torrentName)
  if (episode === null) return { work: workKey(title.name, title.year), ...title }
  const show = title.name.replace(/[\s([-]+(?:s\d{1,2}(?:e\d+)?|season \d+)\b.*$/i, '')
  const number = `s${String(season ?? 0).padStart(2, '0')}e${String(episode).padStart(2, '0')}`
  return { work: `${workKey(show, title.year)}:${number}`, name: `${show} ${number.toUpperCase()}`, year: title.year }
}
