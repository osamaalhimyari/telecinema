import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'

const PER_PAGE = 50

/** Admin → Release alerts: what the 2-hour check found and whether it was sent. */
export default class AdminReleasesController {
  async index({ request, view }: HttpContext) {
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const result = await db.from('release_alerts').orderBy('created_at', 'desc').paginate(page, PER_PAGE)
    const muted = await db.from('release_mutes').count('* as n').first()
    return view.render('admin/releases/index', {
      rows: result.all(),
      page,
      lastPage: result.lastPage,
      mutedCount: Number(muted?.n ?? 0),
    })
  }
}
