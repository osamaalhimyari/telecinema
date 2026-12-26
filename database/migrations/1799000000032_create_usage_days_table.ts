import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * usage_days: one row a day for Admin → Usage. The server writes it while it
 * runs: the most rooms open at once, the most viewers at once, and how much
 * storage was in use at the last reading of the day. Days before this table
 * existed have no row.
 *
 * Adds only.
 */
export default class extends BaseSchema {
  protected tableName = 'usage_days'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.string('day', 10).notNullable().unique() // YYYY-MM-DD (UTC, like the traffic of the helpers)
      table.integer('peak_rooms').notNullable().defaultTo(0)
      table.integer('peak_viewers').notNullable().defaultTo(0)
      table.bigInteger('storage_bytes').nullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
