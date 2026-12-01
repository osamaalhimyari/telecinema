import { resolvePage, TopCinemaError } from '#services/topcinema/topcinema_scraper'
import { activeSites } from '#services/scrapers/site_registry'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * JSON API for the ISOLATED "topcinema direct download" second source.
 *
 *   GET /api/topcinema/hosts    — the mirrors the viewer may pick between
 *   GET /api/topcinema/resolve  — turn a page url the app found into direct,
 *                                 downloadable MP4 links
 *
 * There is no discovery endpoint on purpose: the app walks the site itself
 * (this server's IP is blocked there), and only hands over the page it landed
 * on. Resolution has to happen here because the file host binds each link to
 * the IP that requested it, and this server is what downloads the file for a
 * `download` room. See the scraper's header for the full split.
 *
 * The Flutter client feeds a chosen link into the normal `download` room flow —
 * this controller reuses nothing from the torrent/room path. Responses follow
 * the `{ success, message?, data? }` envelope.
 */
export default class TopcinemaApiController {
  /**
   * GET /api/topcinema/hosts
   *
   * Returns `{ hosts: [{ id, label, url }] }` — the admin-managed mirrors, in
   * try order. The client offers these as the "Direct link N" choices and
   * scrapes the one the viewer picks, so an admin adding a mirror reaches every
   * device without an app update.
   */
  async hosts({ response }: HttpContext) {
    const sites = await activeSites('topcinema')
    return response.json({ success: true, data: { hosts: sites } })
  }

  /**
   * GET /api/topcinema/resolve?pageUrl=<episode or movie page>
   *
   * Returns `{ page, sources: [{ quality, label, resolution, sizeMb, url }] }`,
   * highest quality first.
   */
  async resolve({ request, response }: HttpContext) {
    const pageUrl = String(request.input('pageUrl') ?? '').trim()
    if (!pageUrl) {
      return response.status(422).json({ success: false, message: 'page_url_required' })
    }
    try {
      const data = await resolvePage(pageUrl)
      return response.json({ success: true, data })
    } catch (error) {
      return this.fail(response, error)
    }
  }

  /**
   * "The site had nothing" (404) and "we couldn't reach the site" (502) are
   * different problems for the viewer — one means try another spelling, the
   * other means try again later — so the scraper's key decides the status.
   */
  private fail(response: HttpContext['response'], error: unknown) {
    if (error instanceof TopCinemaError) {
      const status = error.message === 'topcinema_unavailable' ? 502 : 404
      return response.status(status).json({ success: false, message: error.message })
    }
    return response.status(502).json({ success: false, message: 'topcinema_unavailable' })
  }
}
