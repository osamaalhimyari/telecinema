import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * A storage helper: a separate small server that keeps room videos on its own
 * disk (the storage helper, its own repo). `secret` is the shared key, stored encrypted
 * with the app key; use `helperKey()` in `#services/storage_helpers` to read it.
 */
export default class StorageHelper extends BaseModel {
  static table = 'storage_helpers'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  /** Base address, no trailing slash (e.g. https://s1.example.com). */
  @column()
  declare url: string

  @column({ serializeAs: null })
  declare secret: string

  @column({ consume: (v) => Boolean(v) })
  declare enabled: boolean

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare maxBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare usedBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare freeBytes: number | null

  @column()
  declare filesCount: number | null

  @column()
  declare version: string | null

  @column()
  declare trafficMonth: string | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare servedMonthBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare downloadedMonthBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare servedTotalBytes: number | null

  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare downloadedTotalBytes: number | null

  /** JSON: `[{ day: 'YYYY-MM-DD', served, downloaded }]`, as the helper reports it (v1.2.0+). */
  @column({ serializeAs: null })
  declare trafficDays: string | null

  /** Bytes sent to viewers each second, right now (helper v1.3.0+). */
  @column({ consume: (v) => (v === null ? null : Number(v)) })
  declare bytesPerSec: number | null

  /** Downloads from links running on the helper now (helper v1.3.0+). */
  @column()
  declare runningCount: number | null

  @column()
  declare lastError: string | null

  @column.dateTime()
  declare lastSeenAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime | null

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
