// Explore from the built-in index: what the pages ask, put to magdex, and its titles and torrents as the pages show them.
import { SourceError, toTile } from '@magplay/indexers'
import type { ContentType, ExploreRelease, ExploreTitleInfo, Facets, TitleBrowser } from '@magplay/indexers'
import { badges, detectEpisode } from '@magplay/release-info'
import type { Magdex, Title, TitleFilter, Torrent } from 'magdex'

const PAGE = 60
const RELEASES = 500

/** Newznab categories. Only films and series have titles; the rest is listed by its newest torrents. */
const CATEGORIES: Record<ContentType, number> = {
  movie: 2000, tv_show: 5000, music: 3000, audiobook: 3030, ebook: 7000, comic: 7030, game: 1000, software: 4000, xxx: 6000, unknown: 8000,
}

const pad = (n: number): string => String(n).padStart(2, '0')

function toRelease (t: Torrent): ExploreRelease {
  const { season, episode } = detectEpisode(t.name)
  return {
    infoHash: t.hash,
    name: t.name,
    size: t.size,
    seeders: t.swarm?.seeders ?? null,
    episode: season === null || episode === null ? null : `S${pad(season)}E${pad(episode)}`,
    publishedAt: new Date(t.added * 1000).toISOString(),
    ...badges(t.name),
  }
}

const toTitle = (t: Title): ExploreTitleInfo => ({
  type: t.type,
  source: 'imdb',
  id: t.imdb,
  title: t.title,
  year: t.year,
  rating: t.rating,
  runtime: t.runtime,
  overview: null, // IMDb's files have none
  genres: t.genres,
  links: [{ source: 'imdb', url: `https://www.imdb.com/title/${t.imdb}/` }],
})

/** The torrent engine can't play v2-only torrents. */
const playable = (torrents: Torrent[]): Torrent[] => torrents.filter(t => !t.hashV2)

/** `index` throws while the index can't be asked. */
export function createMagdexBrowser (index: () => Magdex): TitleBrowser {
  const isTitled = (type: ContentType): type is TitleFilter['type'] => type === 'movie' || type === 'tv_show'

  /** The index, once it has something to browse. */
  async function titled (): Promise<Magdex> {
    const magdex = index()
    if (await magdex.hasTitles()) return magdex
    const { titles } = await magdex.status()
    throw new SourceError(titles?.error
      ? `Explore couldn't fetch IMDb's list of films and series, and tries again within the hour: ${titles.error}`
      : titles?.matched === 1
        ? 'The built-in index hasn\'t found any films or series yet.'
        : 'Explore is still fetching IMDb\'s list of films and series. Try again in a few minutes.')
  }

  return {
    async check () { await titled() },

    async browse ({ type = 'movie', genre = [], year = [], resolution = [], sort = 'seeders', page = 1 } = {}) {
      if (!isTitled(type)) return { titles: [], hasMore: false }
      const { items, hasMore } = await (await titled()).browse({
        type, genres: genre, years: year, resolutions: resolution.map(r => r.slice(1)), sort, limit: PAGE, offset: (page - 1) * PAGE,
      })
      return { titles: items.flatMap(({ title, top }) => toTile(toTitle(title), playable(top).map(toRelease)) ?? []), hasMore }
    },

    async facets ({ type = 'movie', genre = [], year = [], resolution = [] } = {}): Promise<Facets> {
      if (!isTitled(type)) return { genres: [], years: [], resolutions: [] }
      const counts = await (await titled()).titleCounts({ type, genres: genre, years: year, resolutions: resolution.map(r => r.slice(1)) })
      return {
        genres: counts.genres.map(g => ({ value: g.genre, label: g.genre, count: g.count })),
        years: counts.years.map(y => ({ value: y.year, count: y.count })),
        resolutions: counts.resolutions.map(r => ({ value: `V${r.resolution}`, count: r.count })),
      }
    },

    async latest ({ type = 'movie', limit = 20 } = {}) {
      const newest = await index().latest(CATEGORIES[type], limit)
      return newest.filter(({ torrent }) => !torrent.hashV2).map(({ torrent, title }) => ({ ...toRelease(torrent), title: title && toTitle(title) }))
    },

    async title ({ source, id }) {
      if (source !== 'imdb') return null
      const found = await index().title(id, RELEASES)
      if (!found) return null
      return { ...toTitle(found.title), releases: playable(found.releases).map(toRelease), truncated: found.title.releases > RELEASES }
    },
  }
}
