import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import Report from '#models/report'

const FILTERS = ['open', 'reviewed', 'dismissed', 'all'] as const

/** Admin → Reports: what users reported, newest first, and the decision on each. */
export default class AdminReportsController {
  async index({ request, view }: HttpContext) {
    const asked = String(request.input('show') ?? 'open')
    const filter = (FILTERS as readonly string[]).includes(asked) ? asked : 'open'
    const query = Report.query().orderBy('created_at', 'desc').orderBy('id', 'desc').limit(300)
    if (filter !== 'all') query.where('status', filter)
    const reports = await query

    const counts: Record<string, number> = { open: 0, reviewed: 0, dismissed: 0, all: 0 }
    for (const row of await Report.query().select('status').count('* as total').groupBy('status')) {
      counts[row.status] = Number(row.$extras.total)
      counts.all += Number(row.$extras.total)
    }
    return view.render('admin/reports/index', { reports, filter, counts })
  }

  /** Marks a report reviewed or dismissed, or opens it again. */
  async update({ params, request, response, session }: HttpContext) {
    const row = await Report.findOrFail(params.id)
    const status = String(request.input('status'))
    if (status !== 'open' && status !== 'reviewed' && status !== 'dismissed') {
      session.flash('error', 'Unknown status.')
      return response.redirect().back()
    }
    row.status = status
    row.reviewedAt = status === 'open' ? null : DateTime.now()
    await row.save()
    return response.redirect().back()
  }
}
