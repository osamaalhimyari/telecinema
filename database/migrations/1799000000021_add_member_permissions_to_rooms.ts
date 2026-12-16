import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Per-member room privileges, set by the room creator (Room settings →
 * Privileges). JSON: `{ all: { add, edit, subtitles }, users: { "<id>": {...} } }`.
 * Playback for "all members" stays in `host_only` so older app versions keep
 * working. Null = defaults (see app/services/room_permissions.ts).
 */
export default class extends BaseSchema {
  protected tableName = 'rooms'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.text('member_permissions').nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('member_permissions')
    })
  }
}
