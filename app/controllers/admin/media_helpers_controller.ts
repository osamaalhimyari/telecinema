import type { HttpContext } from '@adonisjs/core/http'
import MediaHelper from '#models/media_helper'
import { helperVersion, helperZip } from '#services/helper_zip'
import { forgetMediaHelpers, mediaErrorMessage, refreshMediaHelper } from '#services/media_helpers'
import { encryptHelperKey, normalizeHelperUrl } from '#services/storage_helpers'
import { buildTrafficChart, chartRange, daysFromJson, shortBytes } from '#services/traffic_chart'

const MIN_KEY_LENGTH = 32
const PAGE_TIMEOUT_MS = 5000

/**
 * Admin → Media servers. Each one is another server (a separate hosting
 * account running `helpers/media`) that passes room cameras and live voice
 * between members, so that traffic does not go through this server.
 */
export default class MediaHelpersController {
  async index({ view, request }: HttpContext) {
    const helpers = await MediaHelper.query().orderBy('id', 'asc')
    // Fresh numbers for the page; a helper that does not answer quickly keeps its last ones.
    await Promise.all(helpers.filter((h) => h.enabled).map((h) => refreshMediaHelper(h, PAGE_TIMEOUT_MS)))

    const rows = helpers.map((h) => ({
      id: h.id,
      name: h.name,
      url: h.url,
      enabled: h.enabled,
      error: h.lastError ? mediaErrorMessage(h.lastError) : null,
      version: h.version,
      rooms: h.roomsCount ?? 0,
      connections: h.connectionsCount ?? 0,
      now: `${shortBytes(h.bytesPerSec ?? 0)}/s`,
      outMonth: shortBytes(h.outMonthBytes ?? 0),
      inMonth: shortBytes(h.inMonthBytes ?? 0),
      outTotal: shortBytes(h.outTotalBytes ?? 0),
      inTotal: shortBytes(h.inTotalBytes ?? 0),
      month: h.trafficMonth,
      lastSeen: h.lastSeenAt ? h.lastSeenAt.toFormat('yyyy-LL-dd HH:mm') : null,
    }))

    const series = helpers
      .map((h) => ({ name: h.name, days: daysFromJson(h.trafficDays, 'out') }))
      .filter((s): s is { name: string; days: Map<string, number> } => s.days !== null)
    const chart = buildTrafficChart(series, chartRange(request.input('days')))

    return view.render('admin/media/index', {
      helpers: rows,
      chart,
      chartTitle: 'Traffic per day (sent to members)',
      chartPath: '/admin/media',
      chartNote: null,
      helperVersion: await helperVersion('media'),
    })
  }

  /** The media helper server as a zip, made from `helpers/media` of this code. */
  async download({ response, session }: HttpContext) {
    try {
      const zip = await helperZip('media')
      response.header('content-type', 'application/zip')
      response.header('content-disposition', `attachment; filename="${zip.name}"`)
      return response.send(zip.data)
    } catch {
      session.flash('error', 'The media helper files are not on this server.')
      return response.redirect('/admin/media')
    }
  }

  async store({ request, response, session }: HttpContext) {
    const name = String(request.input('name') ?? '').trim().slice(0, 80)
    const url = normalizeHelperUrl(String(request.input('url') ?? ''))
    const key = String(request.input('key') ?? '').trim()
    if (!name || !url) {
      session.flash('error', 'Enter a name and a valid address (https://…).')
      return response.redirect('/admin/media')
    }
    if (key.length < MIN_KEY_LENGTH) {
      session.flash('error', `The key must be at least ${MIN_KEY_LENGTH} characters, the same as HELPER_KEY on the helper.`)
      return response.redirect('/admin/media')
    }
    if (await MediaHelper.findBy('url', url)) {
      session.flash('error', 'A media server with that address already exists.')
      return response.redirect('/admin/media')
    }
    const helper = await MediaHelper.create({ name, url, secret: encryptHelperKey(key), enabled: true })
    if (await refreshMediaHelper(helper)) {
      session.flash('success', `Added "${name}". Rooms can use it now.`)
    } else {
      helper.enabled = false
      await helper.save()
      session.flash(
        'error',
        `Added "${name}" but it is switched off: ${mediaErrorMessage(helper.lastError ?? '')} Fix it, then press Check.`
      )
    }
    forgetMediaHelpers()
    return response.redirect('/admin/media')
  }

  async update({ params, request, response, session }: HttpContext) {
    const helper = await MediaHelper.findOrFail(params.id)
    const name = String(request.input('name') ?? '').trim().slice(0, 80)
    const url = normalizeHelperUrl(String(request.input('url') ?? ''))
    const key = String(request.input('key') ?? '').trim()
    if (!name || !url) {
      session.flash('error', 'Enter a name and a valid address (https://…).')
      return response.redirect('/admin/media')
    }
    if (key && key.length < MIN_KEY_LENGTH) {
      session.flash('error', `The key must be at least ${MIN_KEY_LENGTH} characters.`)
      return response.redirect('/admin/media')
    }
    helper.merge({ name, url, enabled: request.input('enabled') === '1' })
    if (key) helper.secret = encryptHelperKey(key)
    await helper.save()
    forgetMediaHelpers()
    session.flash('success', `Saved "${helper.name}".`)
    return response.redirect('/admin/media')
  }

  async check({ params, response, session }: HttpContext) {
    const helper = await MediaHelper.findOrFail(params.id)
    const status = await refreshMediaHelper(helper)
    if (!status) {
      session.flash('error', `"${helper.name}": ${mediaErrorMessage(helper.lastError ?? '')}`)
    } else {
      session.flash(
        'success',
        `"${helper.name}" is reachable: ${status.rooms} room(s), ${status.connections} member(s) connected now.`
      )
    }
    return response.redirect('/admin/media')
  }

  async destroy({ params, response, session }: HttpContext) {
    const helper = await MediaHelper.findOrFail(params.id)
    await helper.delete()
    forgetMediaHelpers()
    session.flash('success', `Removed "${helper.name}". Rooms on it move to another media server or to this server.`)
    return response.redirect('/admin/media')
  }
}
