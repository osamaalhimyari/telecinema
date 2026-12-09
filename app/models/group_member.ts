import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

export type GroupRole = 'owner' | 'member'

/** Membership of a user in a group (table `watch_group_members`). */
export default class GroupMember extends BaseModel {
  static table = 'watch_group_members'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare groupId: number

  @column()
  declare userId: number

  @column()
  declare role: GroupRole

  /** No group-wide push notifications for this member (their choice). */
  @column({ consume: (v) => !!v })
  declare muted: boolean

  @column.dateTime({ autoCreate: true })
  declare joinedAt: DateTime

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
