import type { HttpContext } from '@adonisjs/core/http'
import { CatalogError } from '#services/catalog_http'
import { searchTorrents, validTorrentQuery } from '#services/catalog_torrents'
import { fetchImdbSeason } from '#services/catalog_imdb'
import {
  cinemaCatalog,
  cinemaMovie,
  cinemaResolve,
  cinemaSearch,
  cinemaSeason,
  cinemaSeries,
} from '#services/catalog_egybest'
import {
  topcinemaMoviePages,
  topcinemaSeasonPage,
  topcinemaSeriesByName,
} from '#services/catalog_topcinema'

/**
 * Server pass-throughs for the website's Browse / title / source-picker pages:
 * the sources the app calls from the phone but a browser cannot (no CORS, or
 * headers a page may not send). Every route validates its params and talks to
 * one fixed upstream; responses use the `{ success, data }` envelope.
 */
export default class CatalogController {
  private fail(response: HttpContext['response'], error: unknown) {
    if (error instanceof CatalogError) {
      return response.status(error.status).json({ success: false, message: error.message })
    }
    return response.status(502).json({ success: false, message: 'error_unknown' })
  }

  private bad(response: HttpContext['response']) {
    return response.status(422).json({ success: false, message: 'error_request_failed' })
  }

  private posInt(v: unknown, max = 1e9): number | null {
    const n = Number(v)
    return Number.isInteger(n) && n > 0 && n <= max ? n : null
  }

  /** GET /api/catalog/torrents?q=<tt id or text> — apibay search, most-seeded first. */
  async torrents({ request, response }: HttpContext) {
    const q = String(request.input('q') ?? '').trim()
    if (!validTorrentQuery(q)) return this.bad(response)
    try {
      return response.json({ success: true, data: { torrents: await searchTorrents(q) } })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /** GET /api/catalog/imdb/episodes?id=tt…&season=N — IMDb episode ratings. */
  async imdbEpisodes({ request, response }: HttpContext) {
    const id = String(request.input('id') ?? '').trim()
    const season = this.posInt(request.input('season') ?? 1, 500)
    if (!/^tt\d{5,10}$/.test(id) || !season) return this.bad(response)
    try {
      return response.json({ success: true, data: await fetchImdbSeason(id, season) })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /** GET /api/catalog/cinema/list?listing=movies|series&page=N */
  async cinemaList({ request, response }: HttpContext) {
    const listing = request.input('listing')
    const page = this.posInt(request.input('page') ?? 1, 5000)
    if ((listing !== 'movies' && listing !== 'series') || !page) return this.bad(response)
    try {
      return response.json({ success: true, data: await cinemaCatalog(listing, page) })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /** GET /api/catalog/cinema/search?q= */
  async cinemaSearch({ request, response }: HttpContext) {
    const q = String(request.input('q') ?? '').trim()
    if (!q || q.length > 100) return this.bad(response)
    try {
      return response.json({ success: true, data: { items: await cinemaSearch(q) } })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /** GET /api/catalog/cinema/title/:type/:id — movie or series detail. */
  async cinemaTitle({ params, response }: HttpContext) {
    const id = this.posInt(params.id)
    if (!id || (params.type !== 'movie' && params.type !== 'series')) return this.bad(response)
    try {
      const detail = params.type === 'series' ? await cinemaSeries(id) : await cinemaMovie(id)
      return response.json({ success: true, data: { detail } })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /** GET /api/catalog/cinema/season/:id — a season's episodes with their servers. */
  async cinemaSeason({ params, response }: HttpContext) {
    const id = this.posInt(params.id)
    if (!id) return this.bad(response)
    try {
      return response.json({ success: true, data: { episodes: await cinemaSeason(id) } })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /**
   * GET /api/catalog/cinema/resolve?kind=movie|season&id=N&link=<server link>
   * — the link is matched against that title's own server list before anything
   * is fetched.
   */
  async cinemaResolve({ request, response }: HttpContext) {
    const kind = request.input('kind')
    const id = this.posInt(request.input('id'))
    const link = String(request.input('link') ?? '')
    if ((kind !== 'movie' && kind !== 'season') || !id || !link || link.length > 2000) {
      return this.bad(response)
    }
    try {
      return response.json({ success: true, data: { streams: await cinemaResolve(kind, id, link) } })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /** GET /api/catalog/topcinema/series?name=&host=  or  ?url=<season page> */
  async topcinemaSeries({ request, response }: HttpContext) {
    const url = String(request.input('url') ?? '').trim()
    const name = String(request.input('name') ?? '').trim()
    const host = String(request.input('host') ?? '').trim()
    try {
      if (url) {
        if (url.length > 1000) return this.bad(response)
        return response.json({ success: true, data: await topcinemaSeasonPage(url) })
      }
      if (!name || name.length > 120 || !host) return this.bad(response)
      return response.json({ success: true, data: await topcinemaSeriesByName(name, host) })
    } catch (e) {
      return this.fail(response, e)
    }
  }

  /** GET /api/catalog/topcinema/movie-pages?name=&host= — candidate pages to resolve. */
  async topcinemaMoviePages({ request, response }: HttpContext) {
    const name = String(request.input('name') ?? '').trim()
    const host = String(request.input('host') ?? '').trim()
    const year = String(request.input('year') ?? '').trim().slice(0, 4)
    if (!name || name.length > 120 || !host) return this.bad(response)
    try {
      return response.json({ success: true, data: { pages: await topcinemaMoviePages(name, host, year) } })
    } catch (e) {
      return this.fail(response, e)
    }
  }
}
