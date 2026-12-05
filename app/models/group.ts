import { DateTime } from 'luxon'
import { BaseModel, column, hasMany } from '@adonisjs/lucid/orm'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import GroupMember from '#models/group_member'

/**
 * A private group (table `watch_groups`). Rooms and favorites live inside a
 * group and only its members can see them. A group with one member is a
 * "watch alone" group.
 *
 * `isLegacy` marks the one group holding rooms/favorites created before groups
 * existed. It has no owner until the admin assigns one.
 */
export default class Group extends BaseModel {
  static table = 'watch_groups'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  @column()
  declare ownerId: number | null

  @column({ serializeAs: null })
  declare inviteCode: string | null

  @column()
  declare isLegacy: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @hasMany(() => GroupMember)
  declare members: HasMany<typeof GroupMember>
}
