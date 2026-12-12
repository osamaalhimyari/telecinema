import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import { apiUser, userGroupIds } from '#services/access'

const LIST_DAYS = 30

const muteValidator = vine.compile(
  vine.object({
    mediaId: vine.string().trim().regex(/^tt\d+$/),
    muted: vine.boolean(),
  })
)

/**
 * Release alerts for the app's bell: new episodes / movie releases of the
 * titles favorited in my groups, and the titles I turned off.
 */
export default class ReleasesApiController {
  /** GET /api/releases — the last 30 days for titles in my groups + my turned-off titles. */
  async index(ctx: HttpContext) {
    const { response } = ctx
    const user = apiUser(ctx)
    if (!user) return response.status(401).json({ success: false, message: 'unauthenticated' })
    const groups = [...(await userGroupIds(user.id))]
    const since = DateTime.now().minus({ days: LIST_DAYS }).toJSDate()
    const alerts = groups.length
      ? await db
          .from('release_alerts')
          .whereIn('media_id', db.from('favorites').whereIn('group_id', groups).select('media_id'))
          .where('created_at', '>=', since)
          .orderBy('created_at', 'desc')
          .limit(200)
          .select('id', 'media_id', 'media_type', 'title', 'item_key', 'item_name', 'image', 'released_at', 'created_at')
      : []
    const muted = await db.from('release_mutes').where('user_id', user.id).select('media_id')
    return response.ok({
      success: true,
      data: {
        alerts: alerts.map((a) => ({
          id: a.id,
          mediaId: a.media_id,
          mediaType: a.media_type,
          title: a.title,
          itemKey: a.item_key,
          itemName: a.item_name,
          image: a.image,
          releasedAt: a.released_at ? new Date(a.released_at).toISOString() : null,
          createdAt: new Date(a.created_at).toISOString(),
        })),
        muted: muted.map((m) => m.media_id),
      },
    })
  }

  /** POST /api/releases/mute { mediaId, muted } — turn a title's alerts off / on (kept on the server). */
  async mute(ctx: HttpContext) {
    const { request, response } = ctx
    const user = apiUser(ctx)
    if (!user) return response.status(401).json({ success: false, message: 'unauthenticated' })
    const { mediaId, muted } = await request.validateUsing(muteValidator)
    if (muted) {
      const exists = await db.from('release_mutes').where({ user_id: user.id, media_id: mediaId }).first()
      if (!exists) await db.table('release_mutes').insert({ user_id: user.id, media_id: mediaId, created_at: new Date() })
    } else {
      await db.from('release_mutes').where({ user_id: user.id, media_id: mediaId }).delete()
    }
    return response.ok({ success: true, data: { mediaId, muted } })
  }
}
