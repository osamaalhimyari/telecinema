import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * A media helper: a separate small server (`helpers/media`) that passes room
 * cameras and live voice between members. `secret` is the shared key, stored
 * encrypted with the app key; read it with `helperKey()` in
 * `#services/storage_helpers`.
 */
export default class MediaHelper extends BaseModel {
  static table = 'media_helpers'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  /** Base address, no trailing slash (e.g. https://m1.example.com). */
  @column()
  declare url: string

  @column({ serializeAs: null })
  declare secret: string

  @column({ consume: (v) => Boolean(v) })
  declare enabled: boolean

  @column()
  declare version: string | null

  @column()
  declare roomsCount: number | null

  @column()
  declare connectionsCount: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare bytesPerSec: number | null

  @column()
  declare trafficMonth: string | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare inMonthBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare outMonthBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare inTotalBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare outTotalBytes: number | null

  /** JSON: `[{ day: 'YYYY-MM-DD', in, out }]`, as the helper reports it. */
  @column({ serializeAs: null })
  declare trafficDays: string | null

  @column()
  declare lastError: string | null

  @column.dateTime()
  declare lastSeenAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime | null

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
