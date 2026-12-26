import { BaseModel, column } from '@adonisjs/lucid/orm'
import { DateTime } from 'luxon'

/** One day of Admin → Usage (table `usage_days`). */
export default class UsageDay extends BaseModel {
  static table = 'usage_days'

  @column({ isPrimary: true })
  declare id: number

  /** `YYYY-MM-DD`, UTC. */
  @column()
  declare day: string

  /** The most rooms with someone inside at one time. */
  @column()
  declare peakRooms: number

  /** The most viewers connected at one time. */
  @column()
  declare peakViewers: number

  /** Storage in use at the day's last reading: this server and its storage servers. */
  @column()
  declare storageBytes: number | null

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
