import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * reports: a message or a room that a user reported, for the admin to review.
 * The chat is only kept in memory, so the reported message's text and sender
 * are copied into the row when the report is made.
 *
 * Adds only.
 */
export default class extends BaseSchema {
  protected tableName = 'reports'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.string('kind', 16).notNullable() // message | room
      table.string('room_slug', 255).notNullable()
      table.string('room_name', 255).notNullable()
      table.integer('reporter_id').unsigned().nullable()
      table.string('reporter_name', 255).notNullable()
      table.integer('target_user_id').unsigned().nullable()
      table.string('target_name', 255).nullable()
      table.string('message_id', 64).nullable()
      table.text('message_text').nullable()
      table.boolean('message_voice').notNullable().defaultTo(false)
      table.string('reason', 300).nullable()
      table.string('status', 16).notNullable().defaultTo('open') // open | reviewed | dismissed
      table.timestamp('reviewed_at').nullable()
      table.timestamp('created_at').notNullable()
      table.index(['status', 'created_at'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
