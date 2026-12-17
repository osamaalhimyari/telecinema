import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import DeviceToken from '#models/device_token'
import type { DevicePlatform } from '#models/device_token'
import { apiUser, findRoomForUser } from '#services/access'
import { normalizeLang } from '#services/i18n'
import { inviteToRoom, pushStatus, webPushConfig } from '#services/push'

const PLATFORMS: DevicePlatform[] = ['android', 'ios', 'web']
/** One invite per sender and room in this window (ms). */
const INVITE_COOLDOWN_MS = 10_000
const lastInvite = new Map<string, number>()

/**
 * Push notifications for the app and the website (same endpoints; the website
 * calls them with its session). A device that turns notifications on
 * registers its Firebase token here; turning them off removes it.
 *
 * Every response follows the `{ success, message?, data? }` envelope.
 */
export default class PushApiController {
  /** GET /api/push/config — whether pushes can be sent, and the web values. */
  async config({ response }: HttpContext) {
    const status = await pushStatus()
    return response.json({
      success: true,
      data: { enabled: status === 'ok', web: status === 'ok' ? await webPushConfig() : null },
    })
  }

  /**
   * POST /api/push/register { token, platform?, lang?, actions? } —
   * notifications on. `actions`: this app draws invites with answer buttons.
   */
  async register(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'Please sign in.' })
    const token = String(ctx.request.input('token') ?? '').trim()
    if (token.length < 20 || token.length > 512) {
      return ctx.response.status(422).json({ success: false, message: 'Invalid token.' })
    }
    const wanted = String(ctx.request.input('platform') ?? 'android') as DevicePlatform
    const platform = PLATFORMS.includes(wanted) ? wanted : 'android'
    const lang = normalizeLang(ctx.request.input('lang'))
    // A token belongs to one device; a new sign-in on it takes the row over.
    await DeviceToken.updateOrCreate({ token }, { userId: user.id, platform, lang, actions: ctx.request.input('actions') === true })
    return ctx.response.json({ success: true })
  }

  /** POST /api/push/unregister { token } — notifications off / signing out. */
  async unregister(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'Please sign in.' })
    const token = String(ctx.request.input('token') ?? '').trim()
    if (token) await DeviceToken.query().where('token', token).where('user_id', user.id).delete()
    return ctx.response.json({ success: true })
  }

  /**
   * POST /api/rooms/:slug/invite { userIds?: number[] } — notify the room's
   * group to come and watch: everyone else, or only the listed members. They
   * show as waiting in the room until they answer (`rsvp`).
   */
  async invite(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'Please sign in.' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'Room not found.' })

    const raw = ctx.request.input('userIds')
    const userIds = Array.isArray(raw)
      ? raw.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0)
      : null
    if (userIds && !userIds.length) {
      return ctx.response.status(422).json({ success: false, message: 'No members chosen.' })
    }

    const key = `${user.id}:${room.id}`
    const now = Date.now()
    if (now - (lastInvite.get(key) ?? 0) < INVITE_COOLDOWN_MS) {
      return ctx.response.status(429).json({ success: false, message: 'Please wait a moment.' })
    }
    lastInvite.set(key, now)
    if (lastInvite.size > 5000) lastInvite.clear()

    const result = await inviteToRoom(room, user, userIds)
    logger.info(
      { room: room.slug, from: user.id, to: userIds ?? 'all', status: result.status, devices: result.devices, sent: result.sent },
      '[push] invite'
    )
    if (result.status !== 'ok') {
      return ctx.response.status(503).json({ success: false, message: 'push_not_configured' })
    }
    return ctx.response.json({ success: true, data: { sent: result.sent, devices: result.devices } })
  }
}
