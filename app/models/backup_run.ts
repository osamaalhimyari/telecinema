import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/** One run of the database backup (`#services/db_backup`). */
export default class BackupRun extends BaseModel {
  static table = 'backup_runs'

  @column({ isPrimary: true })
  declare id: number

  /** `schedule` or `manual`. */
  @column()
  declare trigger: string

  @column({ consume: (v) => Boolean(v) })
  declare ok: boolean

  @column()
  declare tablesCount: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare rowsCount: number | null

  @column()
  declare seconds: number | null

  @column()
  declare error: string | null

  @column.dateTime()
  declare startedAt: DateTime | null

  @column.dateTime()
  declare finishedAt: DateTime | null
}
