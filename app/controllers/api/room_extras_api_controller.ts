import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import GroupMember from '#models/group_member'
import QuickMessage from '#models/quick_message'
import { RSVP_ANSWERS } from '#models/room_rsvp'
import type Room from '#models/room'
import { apiUser, findRoomForUser, isRoomHost } from '#services/access'
import { refreshRoomHost, transferRoom } from '#start/socket'
import { listRoomEvents } from '#services/room_events'
import { broadcastRsvp, rsvpList, saveRsvp } from '#services/room_rsvp'
import { ROOM_ACTIONS, canDo, readPermissions, setHostOnly, writePermissions } from '#services/room_permissions'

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

  /** GET /api/rooms/:slug/rsvp — everyone's answers, and who was invited but has not answered. */
  async rsvpIndex(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    return ctx.response.json({ success: true, data: { items: await rsvpList(room) } })
  }

  /**
   * POST /api/rooms/:slug/rsvp { answer?: 'coming' | 'later' | 'declined' |
   * null, note?: string } — my answer (null withdraws it) and note; a missing
   * field stays as it is. The room gets the new list live (`rsvp`).
   */
  async rsvpAnswer(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    const body = ctx.request.body()
    const answer = body.answer === '' ? null : body.answer
    const note = typeof body.note === 'string' ? body.note : body.note === null ? '' : undefined
    if ((answer && !RSVP_ANSWERS.includes(answer)) || (answer === undefined && note === undefined)) {
      return ctx.response.status(422).json({ success: false, message: 'invalid_answer' })
    }
    await saveRsvp(room, user.id, answer, note)
    return ctx.response.json({ success: true, data: { items: await broadcastRsvp(room) } })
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
   * PUT /api/rooms/:slug/permissions { all: {control, add, edit, subtitles, delete},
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

  /**
   * POST /api/rooms/:slug/transfer { target: "<slug>" } — takes everyone in
   * this room to another room. Needs the `transfer` privilege (the creator
   * always has it). The target must be a room the caller can open, in the
   * same group (so every member can open it too) and without a password.
   */
  async transfer(ctx: HttpContext) {
    const user = apiUser(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) return ctx.response.status(404).json({ success: false, message: 'room_not_found' })
    if (!(await canDo(user, room, 'transfer'))) {
      return ctx.response.status(403).json({ success: false, message: 'no_permission' })
    }
    const wanted = String(ctx.request.input('target') ?? '').trim()
    const target = wanted && wanted !== room.slug ? await findRoomForUser(wanted, user) : null
    if (!target || target.groupId === null || target.groupId !== room.groupId) {
      return ctx.response.status(404).json({ success: false, message: 'transfer_target_not_found' })
    }
    if (target.hasPassword) {
      return ctx.response.status(422).json({ success: false, message: 'transfer_target_locked' })
    }
    transferRoom(room.slug, { slug: target.slug, name: target.name }, (user.fullName ?? '').slice(0, 30))
    return ctx.response.json({ success: true, data: { slug: target.slug, name: target.name } })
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
