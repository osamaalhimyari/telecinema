import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * A phone (app) or a browser (website) seen while Settings → Devices is on.
 * `status` is the admin's decision: `new` (none yet: follows the default),
 * `approved` or `blocked`. See `#services/device_gate`.
 */
export default class Device extends BaseModel {
  static table = 'devices'

  @column({ isPrimary: true })
  declare id: number

  /** `app:<id>` or `web:<id>`. */
  @column()
  declare deviceKey: string

  /** Short code the device shows on its waiting screen. */
  @column()
  declare code: string

  @column()
  declare kind: 'app' | 'web'

  @column()
  declare name: string | null

  @column()
  declare status: 'new' | 'approved' | 'blocked'

  /** The account last signed in on it. */
  @column()
  declare userId: number | null

  @column()
  declare lastIp: string | null

  @column.dateTime()
  declare lastSeenAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime
}
