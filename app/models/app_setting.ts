import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * One configuration value edited from the admin Settings page. Read through
 * `#services/app_settings`, never directly — that service caches, decrypts
 * secrets and applies the env/code fallbacks.
 */
export default class AppSetting extends BaseModel {
  static table = 'app_settings'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare section: string

  @column()
  declare key: string

  @column({ serializeAs: null })
  declare value: string | null

  @column()
  declare isSecret: boolean

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
