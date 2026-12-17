import { DateTime } from 'luxon'
import RoomRsvp, { type RsvpAnswer } from '#models/room_rsvp'
import type Room from '#models/room'
import { io } from '#start/socket'

/*
|--------------------------------------------------------------------------
| Who's coming — answers to an invite or to a scheduled watch time
|--------------------------------------------------------------------------
|
| One `room_rsvps` row per room and member: an answer with an optional note,
| or `pending` for an invited member who has not answered. With no watch time
| ahead, answers belong to an invite and are shown for a day.
*/

export const NOTE_MAX_LENGTH = 200
const INVITE_HOURS = 24

const isUpcoming = (room: Room) => !!room.startsAt && room.startsAt > DateTime.now()
const isRecent = (row: RoomRsvp) => !!row.updatedAt && row.updatedAt > DateTime.now().minus({ hours: INVITE_HOURS })

/** The room's answers that still matter, oldest first. */
export async function rsvpList(room: Room) {
  const rows = await RoomRsvp.query().where('room_id', room.id).preload('user').orderBy('updated_at', 'asc')
  return rows
    .filter((r) => isUpcoming(room) || isRecent(r))
    .map((r) => ({
      userId: r.userId,
      name: r.user.displayName,
      avatarUrl: r.user.avatarUrl,
      answer: r.answer,
      note: r.note,
      invited: r.invited,
    }))
}

/** Sends the room its current list (`rsvp`) and returns it. */
export async function broadcastRsvp(room: Room) {
  const items = await rsvpList(room)
  io?.to(room.slug).emit('rsvp', { items })
  return items
}

/**
 * Saves a member's answer. `answer` undefined keeps the current one (a note
 * only), null withdraws it: an invited member is then waiting again. `note`
 * undefined keeps the current note, empty clears it.
 */
export async function saveRsvp(room: Room, userId: number, answer?: RsvpAnswer | null, note?: string): Promise<void> {
  const row =
    (await RoomRsvp.query().where('room_id', room.id).where('user_id', userId).first()) ??
    new RoomRsvp().fill({ roomId: room.id, userId, answer: 'pending', note: null, invited: false })
  if (answer === null) {
    if (!row.invited) {
      if (row.$isPersisted) await row.delete()
      return
    }
    row.merge({ answer: 'pending', note: null })
  } else if (answer) row.answer = answer
  if (note !== undefined) row.note = note.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX_LENGTH) || null
  // Also when nothing else changed: the answer counts from now.
  row.updatedAt = DateTime.now()
  await row.save()
}

/**
 * Marks members as invited. An invite asks again, so an earlier answer is
 * cleared, except "coming" from the last day or for the watch time ahead.
 */
export async function markInvited(room: Room, userIds: number[]): Promise<void> {
  if (!userIds.length) return
  const rows = await RoomRsvp.query().where('room_id', room.id).whereIn('user_id', userIds)
  const known = new Map(rows.map((r) => [r.userId, r]))
  for (const userId of userIds) {
    const row = known.get(userId) ?? new RoomRsvp().fill({ roomId: room.id, userId })
    const keep = row.answer === 'coming' && (isUpcoming(room) || isRecent(row))
    if (!keep) row.merge({ answer: 'pending', note: null })
    row.merge({ invited: true, updatedAt: DateTime.now() })
    await row.save()
  }
  await broadcastRsvp(room)
}
