import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Event themes: the days a theme shows by itself (Admin → Themes, "Show
 * from / until"). Whole days in UTC, as YYYY-MM-DD text; both empty means
 * no schedule. Adds two columns only.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('event_themes', (table) => {
      table.string('starts_on', 10).nullable()
      table.string('ends_on', 10).nullable()
    })
  }

  async down() {
    this.schema.alterTable('event_themes', (table) => {
      table.dropColumn('starts_on')
      table.dropColumn('ends_on')
    })
  }
}
