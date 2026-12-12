import { activeSites } from '#services/sources/registry'
import { runSource } from '#services/sources/runner'
import { SourceError } from '#services/sources/errors'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Old TopCinema routes, kept for app versions that call them directly.
 * They answer in the same shape as before but run the `topcinema` source
 * script (resources/sources/topcinema) like every other source.
 *
 *   GET /api/topcinema/hosts    — the mirrors the viewer may pick between
 *   GET /api/topcinema/resolve  — a page url the app found → direct MP4 links
 */
export default class TopcinemaApiController {
  /** `{ hosts: [{ id, label, url }] }` — the admin-managed mirrors, in try order. */
  async hosts({ response }: HttpContext) {
    const sites = await activeSites('topcinema')
    return response.json({ success: true, data: { hosts: sites } })
  }

  /** `{ page, sources: [{ quality, label, resolution, sizeMb, url }] }`, best first. */
  async resolve({ request, response }: HttpContext) {
    const pageUrl = String(request.input('pageUrl') ?? '').trim()
    if (!pageUrl) {
      return response.status(422).json({ success: false, message: 'page_url_required' })
    }
    try {
      const results = await runSource('topcinema', 'resolve', pageUrl)
      const sources = results.map((r) => ({
        quality: r.extra?.quality ?? 'x',
        label: r.label,
        resolution: r.extra?.resolution ?? null,
        sizeMb: r.extra?.sizeMb ?? null,
        url: r.url,
      }))
      return response.json({ success: true, data: { page: pageUrl, sources } })
    } catch (error) {
      if (error instanceof SourceError && error.status < 500) {
        return response.status(404).json({ success: false, message: 'topcinema_not_found' })
      }
      return response.status(502).json({ success: false, message: 'topcinema_unavailable' })
    }
  }
}
