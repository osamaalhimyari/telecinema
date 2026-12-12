import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { allSources, activeSites, sourceInfo } from '#services/sources/registry'
import { queryFrom, runSource } from '#services/sources/runner'
import { SourceError } from '#services/sources/errors'
import { isSourceKey } from '#services/sources/loader'

/**
 * The one API every link source goes through (website and app).
 *
 *   GET  /api/sources?type=movie|series   → the buttons to show
 *   POST /api/sources/:key/find           → results for a title
 *   POST /api/sources/:key/episodes       → seasons / episodes (series)
 *   POST /api/sources/:key/resolve        → a result's ref → final links
 *
 * Nothing here names a source: the list comes from the `sources` table and
 * each call runs that source's script (see app/services/sources/).
 */
export default class SourcesApiController {
  private lang(request: HttpContext['request']): 'en' | 'ar' {
    const q = String(request.input('lang') ?? request.plainCookie('wp_lang', { encoded: false }) ?? '')
    if (q === 'ar' || q === 'en') return q
    return /^ar\b/i.test(request.header('accept-language') ?? '') ? 'ar' : 'en'
  }

  private fail(response: HttpContext['response'], key: string, error: unknown) {
    if (error instanceof SourceError) {
      return response.status(error.status).json({ success: false, message: error.key })
    }
    logger.warn(`[sources] ${key}: ${(error as Error)?.message ?? error}`)
    return response.status(502).json({ success: false, message: 'source_unavailable' })
  }

  async index({ request, response }: HttpContext) {
    const type = request.input('type')
    const lang = this.lang(request)
    const out = []
    for (const row of await allSources()) {
      if (!row.isActive) continue
      try {
        const info = await sourceInfo(row)
        if ((type === 'movie' || type === 'series') && !info.supports.includes(type)) continue
        const sites = await activeSites(row.key)
        out.push({
          ...info,
          label: info.name[lang],
          // The mirror choice is offered only when there is more than one.
          sites: sites.length > 1 ? sites : [],
        })
      } catch (e) {
        // A script that no longer loads simply has no button.
        logger.warn(`[sources] ${row.key} not listed: ${(e as Error)?.message ?? e}`)
      }
    }
    return response.json({ success: true, data: { sources: out } })
  }

  async find({ params, request, response }: HttpContext) {
    if (!isSourceKey(params.key)) return response.status(404).json({ success: false, message: 'source_not_available' })
    try {
      const results = await runSource(params.key, 'find', queryFrom(request.all()), { lang: this.lang(request) })
      return response.json({ success: true, data: { results } })
    } catch (e) {
      return this.fail(response, params.key, e)
    }
  }

  async episodes({ params, request, response }: HttpContext) {
    if (!isSourceKey(params.key)) return response.status(404).json({ success: false, message: 'source_not_available' })
    try {
      const data = await runSource(params.key, 'episodes', queryFrom(request.all()), { lang: this.lang(request) })
      return response.json({ success: true, data })
    } catch (e) {
      return this.fail(response, params.key, e)
    }
  }

  async resolve({ params, request, response }: HttpContext) {
    if (!isSourceKey(params.key)) return response.status(404).json({ success: false, message: 'source_not_available' })
    const ref = request.input('ref')
    if (ref === undefined || ref === null || ref === '') {
      return response.status(422).json({ success: false, message: 'ref_required' })
    }
    try {
      const results = await runSource(params.key, 'resolve', ref, { lang: this.lang(request) })
      return response.json({ success: true, data: { results } })
    } catch (e) {
      return this.fail(response, params.key, e)
    }
  }
}
