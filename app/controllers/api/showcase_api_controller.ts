import { showcaseItems } from '#services/showcase'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * GET /api/showcase — the posters behind the sign-in screens. Public (it is
 * shown before signing in) and it gives out nothing but names and posters of
 * popular titles.
 */
export default class ShowcaseApiController {
  async index({ response }: HttpContext) {
    response.header('Cache-Control', 'public, max-age=1800')
    return response.json({ success: true, data: { items: await showcaseItems() } })
  }
}
