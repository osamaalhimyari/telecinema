import type { HttpContext } from '@adonisjs/core/http'
import Device from '#models/device'
import User from '#models/user'
import { devicesOn, forgetDevices, pendingByDefault, stateOf } from '#services/device_gate'
import { disconnectDevices } from '#start/socket'

const DECISIONS = ['approved', 'blocked', 'new'] as const
const FILTERS = ['all', 'pending', 'approved', 'blocked'] as const

/**
 * Admin → Devices: the phones and browsers that used the site, and the
 * decision for each (approve, block, or none). On/off and the default for
 * new devices are in Settings → Devices.
 */
export default class DevicesController {
  async index({ view, request }: HttpContext) {
    const pendingDefault = await pendingByDefault()
    const filter = FILTERS.includes(request.input('show')) ? (request.input('show') as (typeof FILTERS)[number]) : 'all'
    const q = String(request.input('q') ?? '')
      .trim()
      .slice(0, 60)

    const query = Device.query().orderByRaw('last_seen_at IS NULL').orderBy('last_seen_at', 'desc').limit(300)
    if (filter === 'blocked') query.where('status', 'blocked')
    // "Approved" lists what may enter now; "Pending" what waits. Devices with
    // no decision fall on one side or the other with the default.
    if (filter === 'approved') query.whereIn('status', pendingDefault ? ['approved'] : ['approved', 'new'])
    if (filter === 'pending') query.whereIn('status', pendingDefault ? ['new'] : [])
    if (q) {
      query.where((sub) => {
        sub.where('code', 'like', `%${q.replace(/-/g, '').toUpperCase()}%`).orWhere('name', 'like', `%${q}%`)
      })
    }
    const rows = await query
    const userIds = [...new Set(rows.map((r) => r.userId).filter((id): id is number => !!id))]
    const users = userIds.length ? await User.query().whereIn('id', userIds) : []
    const userOf = new Map(users.map((u) => [u.id, u]))

    const counts = { new: 0, approved: 0, blocked: 0 }
    for (const row of await Device.query().select('status').count('* as total').groupBy('status')) {
      const status = row.status as keyof typeof counts
      if (status in counts) counts[status] = Number(row.$extras.total)
    }

    return view.render('admin/devices/index', {
      enabled: await devicesOn(),
      pendingDefault,
      filter,
      q,
      counts: {
        all: counts.new + counts.approved + counts.blocked,
        pending: pendingDefault ? counts.new : 0,
        approved: counts.approved + (pendingDefault ? 0 : counts.new),
        blocked: counts.blocked,
      },
      devices: rows.map((d) => {
        const user = d.userId ? userOf.get(d.userId) : undefined
        return {
          id: d.id,
          code: `${d.code.slice(0, 3)}-${d.code.slice(3)}`,
          name: d.name || '—',
          kind: d.kind === 'app' ? 'App' : 'Website',
          status: d.status,
          state: stateOf(d.status, pendingDefault),
          user: user ? user.displayName : null,
          email: user ? user.email : null,
          ip: d.lastIp || '—',
          lastSeen: d.lastSeenAt ? d.lastSeenAt.toFormat('yyyy-LL-dd HH:mm') : '—',
          firstSeen: d.createdAt ? d.createdAt.toFormat('yyyy-LL-dd') : '—',
        }
      }),
    })
  }

  /** POST /admin/devices/:id/status — `status`: approved, blocked, or new (no decision). */
  async update({ params, request, response, session }: HttpContext) {
    const device = await Device.find(params.id)
    const status = request.input('status')
    if (!device || !DECISIONS.includes(status)) {
      session.flash('error', 'Device not found.')
      return response.redirect().back()
    }
    device.status = status
    await device.save()
    forgetDevices()
    // Anything but an approval may leave it without access: drop its live connections.
    if (status !== 'approved') disconnectDevices(device.deviceKey)
    const label = status === 'approved' ? 'approved' : status === 'blocked' ? 'blocked' : 'back to no decision'
    session.flash('success', `Device ${device.code.slice(0, 3)}-${device.code.slice(3)} is ${label}.`)
    return response.redirect().back()
  }

  /** POST /admin/devices/:id/delete — forget the device (it is listed again as new if it comes back). */
  async destroy({ params, response, session }: HttpContext) {
    const device = await Device.find(params.id)
    if (device) {
      await device.delete()
      forgetDevices()
      disconnectDevices(device.deviceKey)
      session.flash('success', 'Device removed from the list.')
    }
    return response.redirect().back()
  }
}
