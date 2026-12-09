import { DateTime } from 'luxon'
import { BaseModel, belongsTo, column } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

export type RsvpAnswer = 'coming' | 'later'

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

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
