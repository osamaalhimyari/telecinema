import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Push-notification targets: one row per signed-in device / browser that has
 * notifications turned on (its Firebase Cloud Messaging token). Turning
 * notifications off, signing out, or Firebase reporting the token as gone
 * deletes the row.
 */
export default class extends BaseSchema {
  protected tableName = 'device_tokens'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table
        .integer('user_id')
        .notNullable()
        .unsigned()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('token', 512).notNullable().unique()
      table.string('platform', 16).notNullable().defaultTo('android')
      // Language the device shows notifications in (en | ar).
      table.string('lang', 5).notNullable().defaultTo('en')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['user_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
