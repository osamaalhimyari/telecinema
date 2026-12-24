import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Event themes (Admin → Themes): one row per uploaded theme file (colours,
 * falling effects and a moving character), for the website and the app.
 * At most one row is active. Adds a table only.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('event_themes', (table) => {
      table.increments('id')
      table.string('key', 40).notNullable().unique()
      table.string('name', 80).notNullable()
      // The checked theme file, as JSON.
      table.text('config', 'longtext').notNullable()
      table.boolean('active').notNullable().defaultTo(false)
      table.timestamp('created_at').nullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('event_themes')
  }
}
