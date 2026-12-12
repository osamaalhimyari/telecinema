import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The user's own language (en | ar) and theme (dark | light), saved on the
 * server so they follow the account to every device, and so notifications are
 * written in the user's language. Null = never chosen (the device decides).
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('lang', 2).nullable()
      table.string('theme', 5).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('lang')
      table.dropColumn('theme')
    })
  }
}
