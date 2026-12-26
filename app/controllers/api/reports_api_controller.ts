import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import Report from '#models/report'
import { apiUser, findRoomForUser } from '#services/access'
import { roomChatMessage } from '#start/socket'

/** Most reports one account may send in an hour. */
const PER_HOUR = 10

/**
 * POST /api/rooms/:slug/report — a user reports a message (`messageId`) or,
 * without one, the room itself. Optional `reason`. The message's text and
 * sender are copied from the room's own chat, so the report shows what was
 * really said, and stays readable after the chat is gone.
 */
export default class ReportsApiController {
  async store(ctx: HttpContext) {
    const { request, response } = ctx
    const user = apiUser(ctx)
    const room = await findRoomForUser(ctx.params.slug, user)
    if (!room || !user) return response.status(404).json({ success: false, message: 'room_not_found' })

    const recent = await Report.query()
      .where('reporter_id', user.id)
      .where('created_at', '>', DateTime.now().minus({ hours: 1 }).toSQL()!)
      .count('* as total')
    if (Number(recent[0].$extras.total) >= PER_HOUR) {
      return response.status(429).json({ success: false, message: 'report_limit' })
    }

    const messageId = String(request.input('messageId') ?? '').slice(0, 64)
    const reason = String(request.input('reason') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null
    const base = {
      roomSlug: room.slug,
      roomName: room.name,
      reporterId: user.id,
      reporterName: user.fullName ?? user.email ?? `#${user.id}`,
      reason,
      status: 'open' as const,
    }

    if (!messageId) {
      await Report.create({ ...base, kind: 'room', messageVoice: false })
      return response.json({ success: true })
    }

    const message = roomChatMessage(room.slug, messageId)
    if (!message) return response.status(404).json({ success: false, message: 'message_not_found' })
    // The same person reporting the same message again changes nothing.
    const again = await Report.query().where('reporter_id', user.id).where('message_id', message.id).first()
    if (!again) {
      await Report.create({
        ...base,
        kind: 'message',
        targetUserId: message.userId ?? null,
        targetName: message.name,
        messageId: message.id,
        messageText: message.audioUrl ? null : message.text,
        messageVoice: !!message.audioUrl,
      })
    }
    return response.json({ success: true })
  }
}
