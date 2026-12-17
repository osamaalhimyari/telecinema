import { DateTime } from 'luxon'
import { BaseModel, belongsTo, column } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

/** What a member can answer. */
export const RSVP_ANSWERS = ['coming', 'later', 'declined'] as const
/** `pending`: invited, no answer yet. */
export type RsvpAnswer = (typeof RSVP_ANSWERS)[number] | 'pending'

/** A member's answer to "are you coming?" for a room (table `room_rsvps`). */
export default class RoomRsvp extends BaseModel {
  static table = 'room_rsvps'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare roomId: number

  @column()
  declare userId: number

  @column()
  declare answer: RsvpAnswer

  /** Short text written with the answer. */
  @column()
  declare note: string | null

  /** Got an "invite to watch" for this room. */
  @column({ consume: (v) => !!v })
  declare invited: boolean

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
