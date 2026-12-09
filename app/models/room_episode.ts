import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * One episode of a series room (table `room_episodes`). The room row plays the
 * current episode; this row keeps the episode's own file, subtitle and where
 * the group stopped in it (snapshotted when the room switches away).
 */
export default class RoomEpisode extends BaseModel {
  static table = 'room_episodes'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare roomId: number

  @column()
  declare position: number

  @column()
  declare title: string

  @column()
  declare videoFilename: string | null

  @column()
  declare subtitleFilename: string | null

  @column()
  declare lastPosition: number | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime | null
}
