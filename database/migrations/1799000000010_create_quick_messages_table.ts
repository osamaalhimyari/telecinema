import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A user's saved one-press chat texts ("quick messages"), so the same list
 * follows the account to every device. `position` keeps the user's order.
 */
export default class extends BaseSchema {
  protected tableName = 'quick_messages'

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
      table.string('text', 200).notNullable()
      table.integer('position').notNullable().defaultTo(0)
      table.index(['user_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
