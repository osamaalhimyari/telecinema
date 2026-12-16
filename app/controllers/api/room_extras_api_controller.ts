import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import GroupMember from '#models/group_member'
import QuickMessage from '#models/quick_message'
import RoomRsvp from '#models/room_rsvp'
import type Room from '#models/room'
import { apiUser, findRoomForUser, isRoomHost } from '#services/access'
import { io, refreshRoomHost } from '#start/socket'
import { listRoomEvents } from '#services/room_events'
import { ROOM_ACTIONS, readPermissions, setHostOnly, writePermissions } from '#services/room_permissions'

const QUICK_MAX_ITEMS = 100
const QUICK_MAX_LENGTH = 200
/** How far ahead a watch time may be scheduled. */
const SCHEDULE_MAX_DAYS = 365

/**
 * Small per-user and per-room options shared by the website and the app:
 * muting a group's notifications, the account's quick messages, and a room's
 * host-only / scheduled-time settings.
 *
 * Every response follows the `{ success, message?, data? }` envelope.
 */
export default class RoomExtrasApiController {
  /** PATCH /api/groups/:id/mute { muted } — my own membership only. */
  async muteGroup(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const member = await GroupMember.query()
      .where('group_id', Number(ctx.params.id))
      .where('user_id', user.id)
      .first()
    if (!member) return ctx.response.status(404).json({ success: false, message: 'group_not_found' })
    member.muted = ctx.request.input('muted') === true || ctx.request.input('muted') === 'true'
    await member.save()
    return ctx.response.json({ success: true, data: { muted: member.muted } })
  }

  /** GET /api/quick-messages — the account's saved texts, in order. */
  async quickIndex(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const rows = await QuickMessage.query().where('user_id', user.id).orderBy('position', 'asc')
    return ctx.response.json({ success: true, data: { items: rows.map((r) => r.text) } })
  }

  /** PUT /api/quick-messages { items: string[] } — replaces the whole list. */
  async quickReplace(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const raw = ctx.request.input('items')
    if (!Array.isArray(raw)) return ctx.response.status(422).json({ success: false, message: 'items must be a list' })
    const items: string[] = []
    for (const v of raw) {
      if (typeof v !== 'string') continue
      const text = v.replace(/\s+/g, ' ').trim().slice(0, QUICK_MAX_LENGTH)
      if (text && !items.includes(text)) items.push(text)
      if (items.length >= QUICK_MAX_ITEMS) break
    }
    await db.transaction(async (trx) => {
      await QuickMessage.query({ client: trx }).where('user_id', user.id).delete()
      if (items.length) {
        await QuickMessage.createMany(
          items.map((text, position) => ({ userId: user.id, text, position })),
          { client: trx }
        )
      }
    })
    return ctx.response.json({ success: true, data: { items } })
  }

  private async rsvpList(room: Room) {
    const rows = await RoomRsvp.query().where('room_id', room.id).preload('user').orderBy('updated_at', 'asc')
    return rows.map((r) => ({
      userId: r.userId,
      name: r.user.displayName,
      avatarUrl: r.user.avatarUrl,
      answer: r.answer,
    }))
  }

  /** GET /api/rooms/:slug/rsvp — everyone's "coming / later" answers. */
  async rsvpIndex(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    return ctx.response.json({ success: true, data: { items: await this.rsvpList(room) } })
  }

  /**
   * POST /api/rooms/:slug/rsvp { answer: 'coming' | 'later' | null } — my
   * answer (null withdraws it). The room gets the new list live (`rsvp`).
   */
  async rsvpAnswer(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    const answer = ctx.request.input('answer')
    if (answer === null || answer === '') {
      await RoomRsvp.query().where('room_id', room.id).where('user_id', user.id).delete()
    } else if (answer === 'coming' || answer === 'later') {
      await RoomRsvp.updateOrCreate({ roomId: room.id, userId: user.id }, { answer })
    } else {
      return ctx.response.status(422).json({ success: false, message: 'invalid_answer' })
    }
    const items = await this.rsvpList(room)
    io?.to(room.slug).emit('rsvp', { items })
    return ctx.response.json({ success: true, data: { items } })
  }

  /**
   * PATCH /api/rooms/:slug/settings { hostOnly?, startsAt? } — room creator or
   * group owner. `startsAt` is an ISO time in the future, or null to clear;
   * changing it re-arms the reminder.
   */
  async roomSettings(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    if (!(await isRoomHost(user, room))) {
      return ctx.response.status(403).json({ success: false, message: 'not_room_manager' })
    }
    const body = ctx.request.body()
    let hostChanged = false
    if ('hostOnly' in body) {
      const hostOnly = body.hostOnly === true || body.hostOnly === 'true'
      hostChanged = hostOnly !== room.hostOnly
      if (hostChanged) setHostOnly(room, hostOnly)
    }
    if ('startsAt' in body) {
      if (body.startsAt === null || body.startsAt === '') {
        room.startsAt = null
      } else {
        const at = DateTime.fromISO(String(body.startsAt))
        if (!at.isValid) return ctx.response.status(422).json({ success: false, message: 'invalid_time' })
        const now = DateTime.now()
        if (at < now.minus({ minutes: 1 }) || at > now.plus({ days: SCHEDULE_MAX_DAYS })) {
          return ctx.response.status(422).json({ success: false, message: 'time_out_of_range' })
        }
        room.startsAt = at.toLocal()
      }
      room.reminderSentAt = null
    }
    await room.save()
    if (hostChanged) await refreshRoomHost(room.slug)
    return ctx.response.json({
      success: true,
      data: { hostOnly: room.hostOnly, startsAt: room.startsAt ? room.startsAt.toISO() : null },
    })
  }

  /**
   * GET /api/rooms/:slug/permissions — room creator only. The group's members
   * with what each may do (`custom` = their own set, else "all members").
   */
  async permissionsShow(ctx: HttpContext) {
    const found = await this.managedRoom(ctx)
    if (!found) return
    return ctx.response.json({ success: true, data: await this.permissionsData(found.room) })
  }

  /**
   * PUT /api/rooms/:slug/permissions { all: {control, add, edit, subtitles},
   * users: { "<id>": {...} } } — room creator only. Every member in the room
   * is told at once (`room_host`).
   */
  async permissionsUpdate(ctx: HttpContext) {
    const found = await this.managedRoom(ctx)
    if (!found) return
    const { room } = found
    const memberIds = (await this.groupMembers(room)).map((m) => m.userId)
    writePermissions(room, ctx.request.body(), memberIds)
    await room.save()
    await refreshRoomHost(room.slug)
    return ctx.response.json({ success: true, data: await this.permissionsData(room) })
  }

  /** The room when the caller is its creator; otherwise answers 401/404/403 and returns null. */
  private async managedRoom(ctx: HttpContext): Promise<{ room: Room } | null> {
    const user = apiUser(ctx)
    if (!user) {
      ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
      return null
    }
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) {
      ctx.response.status(404).json({ success: false, message: 'room_not_found' })
      return null
    }
    if (!(await isRoomHost(user, room))) {
      ctx.response.status(403).json({ success: false, message: 'not_room_manager' })
      return null
    }
    return { room }
  }

  private async groupMembers(room: Room) {
    if (room.groupId === null) return []
    return GroupMember.query().where('group_id', room.groupId).preload('user').orderBy('id', 'asc')
  }

  private async permissionsData(room: Room) {
    const perms = readPermissions(room)
    // The host is not listed: the creator, or the group owner in old rooms
    // with no recorded creator (same rule as `isRoomHost`).
    const isHost = (m: GroupMember) => (room.createdBy ? m.userId === room.createdBy : m.role === 'owner')
    const members = (await this.groupMembers(room))
      .filter((m) => m.user && !isHost(m))
      .map((m) => {
        const own = perms.users[String(m.userId)]
        return {
          id: m.user.id,
          name: m.user.displayName,
          avatarUrl: m.user.avatarUrl,
          custom: !!own,
          permissions: own ?? perms.all,
        }
      })
    return { actions: ROOM_ACTIONS, all: perms.all, members }
  }

  /**
   * GET /api/rooms/:slug/events?from=<sec>&to=<sec> — chat messages and
   * reactions of the room's current episode stamped between two movie times,
   * ordered by time, at most 500 per call. Next page: `from` = last videoTime
   * and `afterId` = last id.
   */
  async events(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    const fromRaw = Number(ctx.request.input('from'))
    const toRaw = ctx.request.input('to')
    const from = Number.isFinite(fromRaw) && fromRaw > 0 ? fromRaw : 0
    const to = toRaw === undefined || toRaw === null || toRaw === '' || !Number.isFinite(Number(toRaw)) ? null : Number(toRaw)
    const afterRaw = Number(ctx.request.input('afterId'))
    const afterId = Number.isInteger(afterRaw) && afterRaw > 0 ? afterRaw : null
    const items = await listRoomEvents(room.id, room.currentEpisodeId ?? null, from, to, 500, afterId)
    return ctx.response.json({ success: true, data: { items } })
  }
}
