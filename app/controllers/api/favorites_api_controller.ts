import Favorite from '#models/favorite'
import Group from '#models/group'
import User from '#models/user'
import { createFavoriteValidator } from '#validators/favorite'
import { isMember, userGroupIds } from '#services/access'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * JSON API for catalogue favorites, consumed by the Flutter client.
 *
 * A favorite belongs to one group; every member of that group sees it, and
 * the same title can be saved in several groups. Without a signed-in user
 * (legacy open mode, sign-in not enforced) the old single global list is
 * served — it lives in the Legacy group.
 *
 * Every response follows the `{ success, message?, data? }` envelope.
 */
export default class FavoritesApiController {
  private user(ctx: HttpContext): User | null {
    return (ctx.auth.use('api').user as User | undefined) ?? null
  }

  private async legacyGroupId(): Promise<number | null> {
    return (await Group.query().where('is_legacy', true).first())?.id ?? null
  }

  /** Group ids the request may read, narrowed by an optional `groupId`. */
  private async readableGroups(ctx: HttpContext): Promise<number[]> {
    const user = this.user(ctx)
    if (!user) {
      const legacy = await this.legacyGroupId()
      return legacy ? [legacy] : []
    }
    const mine = [...(await userGroupIds(user.id))]
    const wanted = Number(ctx.request.input('groupId'))
    if (Number.isInteger(wanted) && wanted > 0) return mine.includes(wanted) ? [wanted] : []
    return mine
  }

  /** GET /api/favorites[?groupId=] — favorites of my groups, newest first. */
  async index(ctx: HttpContext) {
    const groups = await this.readableGroups(ctx)
    const favorites = groups.length
      ? await Favorite.query().whereIn('group_id', groups).orderBy('id', 'desc')
      : []
    return ctx.response.json({
      success: true,
      data: { favorites: favorites.map((f) => f.serialize()) },
    })
  }

  /**
   * POST /api/favorites { groupId, mediaId, mediaType, media } — save a title
   * into a group. Idempotent per group (re-saving refreshes the stored JSON).
   */
  async store(ctx: HttpContext) {
    const { groupId: requested, mediaId, mediaType, media } =
      await ctx.request.validateUsing(createFavoriteValidator)
    const user = this.user(ctx)

    let groupId: number | null
    if (user) {
      if (!requested) {
        return ctx.response.status(422).json({ success: false, message: 'group_required' })
      }
      if (!(await isMember(user.id, requested))) {
        return ctx.response.status(404).json({ success: false, message: 'group_not_found' })
      }
      groupId = requested
    } else {
      groupId = await this.legacyGroupId()
    }

    const payload = JSON.stringify(media)
    const favorite = await Favorite.updateOrCreate(
      { groupId, mediaId },
      { groupId, mediaId, mediaType, payload, userId: user?.id ?? null }
    )
    return ctx.response.json({ success: true, data: { favorite: favorite.serialize() } })
  }

  /** DELETE /api/favorites/:mediaId?groupId= — remove from that group only. Idempotent. */
  async destroy(ctx: HttpContext) {
    const user = this.user(ctx)
    let groupId: number | null
    if (user) {
      groupId = Number(ctx.request.input('groupId'))
      if (!Number.isInteger(groupId) || !(await isMember(user.id, groupId))) {
        return ctx.response.status(404).json({ success: false, message: 'group_not_found' })
      }
    } else {
      groupId = await this.legacyGroupId()
    }
    await Favorite.query().where({ group_id: groupId, media_id: ctx.params.mediaId }).delete()
    return ctx.response.json({ success: true })
  }
}
