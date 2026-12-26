import { BaseModel, column } from '@adonisjs/lucid/orm'
import { DateTime } from 'luxon'

/** A message or a room reported by a user (table `reports`). */
export default class Report extends BaseModel {
  static table = 'reports'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare kind: 'message' | 'room'

  @column()
  declare roomSlug: string

  @column()
  declare roomName: string

  @column()
  declare reporterId: number | null

  @column()
  declare reporterName: string

  @column()
  declare targetUserId: number | null

  @column()
  declare targetName: string | null

  @column()
  declare messageId: string | null

  @column()
  declare messageText: string | null

  @column()
  declare messageVoice: boolean

  @column()
  declare reason: string | null

  @column()
  declare status: 'open' | 'reviewed' | 'dismissed'

  @column.dateTime()
  declare reviewedAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}
