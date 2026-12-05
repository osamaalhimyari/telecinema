import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Project configuration edited from the admin panel (Settings page). One row
 * per (section, key), so a new setting is a new row, not a migration. Secret
 * values are stored encrypted with APP_KEY.
 */
export default class extends BaseSchema {
  protected tableName = 'app_settings'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.string('section', 40).notNullable()
      table.string('key', 60).notNullable()
      table.text('value').nullable()
      table.boolean('is_secret').notNullable().defaultTo(false)
      table.timestamp('updated_at').nullable()
      table.unique(['section', 'key'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
