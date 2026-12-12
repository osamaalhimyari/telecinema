import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * When the admin last signed the user out of every device. A website session
 * that signed in before this time is ended (the app's tokens are deleted).
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.timestamp('signed_out_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('signed_out_at')
    })
  }
}
