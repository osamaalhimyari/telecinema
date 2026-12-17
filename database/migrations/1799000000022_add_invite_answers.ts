import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Answering an invite to watch. `room_rsvps` also holds invited members who
 * have not answered yet (answer `pending`) and an optional note;
 * `device_tokens.actions` marks app versions that draw the invite notification
 * themselves, with answer buttons.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('room_rsvps', (table) => {
      table.string('note', 200).nullable()
      table.boolean('invited').notNullable().defaultTo(false)
    })
    this.schema.alterTable('device_tokens', (table) => {
      table.boolean('actions').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable('room_rsvps', (table) => {
      table.dropColumn('note')
      table.dropColumn('invited')
    })
    this.schema.alterTable('device_tokens', (table) => {
      table.dropColumn('actions')
    })
  }
}
