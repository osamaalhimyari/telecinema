import type { HttpContext } from '@adonisjs/core/http'
import { CatalogError } from '#services/catalog_http'
import { fetchImdbSeason } from '#services/catalog_imdb'
import {
  cinemaCatalog,
  cinemaMovie,
  cinemaSearch,
  cinemaSeason,
  cinemaSeries,
} from '#services/catalog_egybest'

/**
 * Server pass-throughs for the website's Browse / title pages: catalogues the
 * app calls from the phone but a browser cannot (no CORS, or headers a page
 * may not send). Finding video links is not here — every link source runs as
 * a script through /api/sources (app/services/sources/). Every route validates its params and talks to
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
}
