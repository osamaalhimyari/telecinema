import type { HttpContext } from '@adonisjs/core/http'
import type Room from '#models/room'
import { copyRoomValidator } from '#validators/group'
import { apiUser, findRoomForUser, isMember } from '#services/access'
import { copyRoom, roomFromShareToken, shareToken, shareUrl } from '#services/room_share'
import { getViewerCount, setRoomGroup } from '#start/socket'

const invalid = (response: HttpContext['response']) =>
  response.status(404).json({ success: false, message: 'share_link_invalid' })

const unauthenticated = (response: HttpContext['response']) =>
  response.status(401).json({ success: false, message: 'unauthenticated' })

/**
 * Copy-room share links (see `#services/room_share`). Same envelope as the
 * other API controllers; app Bearer token or website session.
 */
export default class RoomShareApiController {
  /** Same shape as GET /api/rooms/:slug `data.room`. */
  private serialize(room: Room) {
    return { ...room.serialize(), viewerCount: getViewerCount(room.slug) }
  }

  /** POST /api/rooms/:slug/share-link → { token, url } (caller must see the room). */
  async create(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return unauthenticated(ctx.response)
    const room = await findRoomForUser(ctx.params.slug, user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    const token = shareToken(room)
    return ctx.response.json({ success: true, data: { token, url: shareUrl(token) } })
  }

  /** GET /api/rooms/shared/:token → a small preview of the shared room. */
  async preview(ctx: HttpContext) {
    const room = await roomFromShareToken(ctx.params.token)
    if (!room) return invalid(ctx.response)
    return ctx.response.json({
      success: true,
      data: {
        room: {
          name: room.name,
          roomType: room.roomType,
          thumbnailFilename: room.thumbnailFilename,
          category: room.category,
          hasPassword: !!room.passwordHash,
        },
      },
    })
  }

  /** POST /api/rooms/shared/:token/copy { groupId } → my copy of the room. */
  async copy(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return unauthenticated(ctx.response)
    const source = await roomFromShareToken(ctx.params.token)
    if (!source) return invalid(ctx.response)
    const { groupId } = await ctx.request.validateUsing(copyRoomValidator)
    if (!(await isMember(user.id, groupId))) {
      return ctx.response.status(404).json({ success: false, message: 'group_not_found' })
    }
    const room = await copyRoom(source, groupId, user)
    setRoomGroup(room.slug, room.groupId)
    return ctx.response.json({ success: true, data: { room: this.serialize(room) } })
  }
}
