import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * storage_helpers: what a storage helper is doing now (helper v1.3.0+), shown
 * in Admin → Storage servers like on the media servers page.
 *  - bytes_per_sec: bytes it sends to viewers each second, right now.
 *  - running_count: downloads from links running on it.
 *
 * Adds only.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('storage_helpers', (table) => {
      table.bigInteger('bytes_per_sec').nullable()
      table.integer('running_count').nullable()
    })
  }

  async down() {
    this.schema.alterTable('storage_helpers', (table) => {
      table.dropColumn('bytes_per_sec')
      table.dropColumn('running_count')
    })
  }
}
