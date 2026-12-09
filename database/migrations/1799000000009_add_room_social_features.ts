import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Room and group options added together:
 *   - `watch_group_members.muted`: this member gets no group-wide push
 *     notifications (new room, reminders, "invite everyone") from the group.
 *   - `rooms.host_only`: only the room creator and the group owner may play,
 *     pause, seek or change speed.
 *   - `rooms.last_position` / `last_position_at`: where the group stopped,
 *     offered as "Continue from …" to the next viewer of an empty room.
 *   - `rooms.starts_at` / `reminder_sent_at`: scheduled watch time and when
 *     its reminder push went out (cleared when the time is changed).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('watch_group_members', (table) => {
      table.boolean('muted').notNullable().defaultTo(false)
    })
    this.schema.alterTable('rooms', (table) => {
      table.boolean('host_only').notNullable().defaultTo(false)
      table.double('last_position').nullable()
      table.timestamp('last_position_at').nullable()
      table.timestamp('starts_at').nullable()
      table.timestamp('reminder_sent_at').nullable()
      table.index(['starts_at'])
    })
  }

  async down() {
    this.schema.alterTable('rooms', (table) => {
      table.dropIndex(['starts_at'])
      table.dropColumn('host_only')
      table.dropColumn('last_position')
      table.dropColumn('last_position_at')
      table.dropColumn('starts_at')
      table.dropColumn('reminder_sent_at')
    })
    this.schema.alterTable('watch_group_members', (table) => {
      table.dropColumn('muted')
    })
  }
}
