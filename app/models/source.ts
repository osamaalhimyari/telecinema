import { BaseModel, column } from '@adonisjs/lucid/orm'
import { DateTime } from 'luxon'

/**
 * A link source (scraper) — one row + one script. See the migration and
 * `app/services/sources/` for how the script is found and run.
 *
 * Declared on `BaseModel` directly (like `ScraperSite`) so it does not depend
 * on the generated `#database/schema`.
 */
export default class Source extends BaseModel {
  static table = 'sources'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare key: string

  @column()
  declare nameEn: string

  @column()
  declare nameAr: string

  @column()
  declare icon: string

  @column()
  declare supportsMovies: boolean

  @column()
  declare supportsSeries: boolean

  /** JSON list of hosts, or null to use the script's own `meta.hosts`. */
  @column()
  declare hosts: string | null

  /** 0 = the script shipped in the repo; N = admin upload number N. */
  @column()
  declare version: number

  @column()
  declare isActive: boolean

  @column()
  declare sortOrder: number

  @column()
  declare lastError: string | null

  @column.dateTime()
  declare lastErrorAt: DateTime | null

  @column.dateTime()
  declare lastOkAt: DateTime | null

  @column.dateTime()
  declare deletedAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  /** The admin's host list, parsed; null when the script's own list applies. */
  get hostList(): string[] | null {
    if (!this.hosts) return null
    try {
      const v = JSON.parse(this.hosts)
      return Array.isArray(v) ? v.map(String) : null
    } catch {
      return null
    }
  }
}
