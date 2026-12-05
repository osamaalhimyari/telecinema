import { BROWSER_UA, CatalogError, cached, readCapped } from '#services/catalog_http'

/**
 * IMDb episode ratings — the app's ImdbRatingsDataSource. IMDb's public GraphQL
 * endpoint refuses browser calls (no CORS, and it needs the
 * `x-imdb-client-name` header), so the website asks this server. One query
 * returns the season list, the series rating and one season's episodes.
 */

const ENDPOINT = 'https://api.graphql.imdb.com/'

const QUERY = `
query Eps($id: ID!, $season: [String!]) {
  title(id: $id) {
    ratingsSummary { aggregateRating voteCount }
    episodes {
      seasons { number }
      episodes(first: 250, filter: {includeSeasons: $season}) {
        edges { node {
          series { episodeNumber { episodeNumber seasonNumber } }
          titleText { text }
          ratingsSummary { aggregateRating voteCount }
          primaryImage { url }
          releaseDate { year month day }
        } }
      }
    }
  }
}`

export interface ImdbEpisode {
  season: number
  episode: number
  title: string | null
  rating: number | null
  votes: number | null
  imageUrl: string | null
}

export interface ImdbSeason {
  season: number
  seasons: number[]
  seriesRating: number | null
  seriesVotes: number | null
  episodes: ImdbEpisode[]
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

/** Card-sized (500px) crop instead of the full-resolution original. */
const sized = (url: unknown): string | null =>
  typeof url === 'string' ? url.replace(/@+\._V1_.*?\.jpg$/, '@._V1_QL75_UX500_.jpg') : null

export function fetchImdbSeason(imdbId: string, season: number): Promise<ImdbSeason> {
  return cached(`imdb:${imdbId}:${season}`, 30 * 60_000, async () => {
    let res: Response
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': BROWSER_UA,
          'x-imdb-client-name': 'telecinema-web',
          'x-imdb-user-country': 'US',
          'x-imdb-user-language': 'en-US',
        },
        body: JSON.stringify({ query: QUERY, variables: { id: imdbId, season: [String(season)] } }),
        signal: AbortSignal.timeout(20_000),
      })
    } catch {
      throw new CatalogError('imdb_unavailable')
    }
    if (res.status !== 200) throw new CatalogError('imdb_unavailable')
    let body: any
    try {
      body = JSON.parse(await readCapped(res))
    } catch {
      throw new CatalogError('imdb_unavailable')
    }
    const title = body?.data?.title
    if (!title) return { season, seasons: [], seriesRating: null, seriesVotes: null, episodes: [] }

    const seasons: number[] = []
    for (const s of title.episodes?.seasons ?? []) {
      const n = num(s?.number)
      if (n !== null) seasons.push(n)
    }
    seasons.sort((a, b) => a - b)

    const episodes: ImdbEpisode[] = []
    for (const e of title.episodes?.episodes?.edges ?? []) {
      const node = e?.node
      const ep = num(node?.series?.episodeNumber?.episodeNumber)
      if (!node || ep === null) continue
      episodes.push({
        season: num(node.series?.episodeNumber?.seasonNumber) ?? season,
        episode: ep,
        title: typeof node.titleText?.text === 'string' ? node.titleText.text : null,
        rating: num(node.ratingsSummary?.aggregateRating),
        votes: num(node.ratingsSummary?.voteCount),
        imageUrl: sized(node.primaryImage?.url),
      })
    }
    episodes.sort((a, b) => a.episode - b.episode)

    return {
      season,
      seasons,
      seriesRating: num(title.ratingsSummary?.aggregateRating),
      seriesVotes: num(title.ratingsSummary?.voteCount),
      episodes,
    }
  })
}
