import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export type DevicePlatform = 'android' | 'ios' | 'web'

/**
 * A device / browser of a user that receives push notifications (table
 * `device_tokens`). `token` is its Firebase Cloud Messaging registration token.
 */
export default class DeviceToken extends BaseModel {
  static table = 'device_tokens'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare token: string

  @column()
  declare platform: DevicePlatform

  /** Language notifications are written in for this device (en | ar). */
  @column()
  declare lang: string

  /** The app draws invites itself, with answer buttons (newer Android versions). */
  @column({ consume: (v) => !!v })
  declare actions: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
