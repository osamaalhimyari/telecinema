import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Storage helpers: separate small servers (on other hosting accounts) that
 * keep room videos on their own disk and serve them to viewers.
 *
 *  - storage_helpers: one row per helper (address, encrypted key, last status)
 *  - helper_files:    which room video file names live on which helper
 *
 * Adds tables only.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('storage_helpers', (table) => {
      table.increments('id')
      table.string('name', 80).notNullable()
      table.string('url', 255).notNullable()
      table.text('secret').notNullable()
      table.boolean('enabled').notNullable().defaultTo(true)
      table.bigInteger('max_bytes').nullable()
      table.bigInteger('used_bytes').nullable()
      table.bigInteger('free_bytes').nullable()
      table.integer('files_count').nullable()
      table.string('version', 20).nullable()
      // Traffic the helper reports: this month (traffic_month = YYYY-MM) and in total.
      table.string('traffic_month', 7).nullable()
      table.bigInteger('served_month_bytes').nullable()
      table.bigInteger('downloaded_month_bytes').nullable()
      table.bigInteger('served_total_bytes').nullable()
      table.bigInteger('downloaded_total_bytes').nullable()
      table.string('last_error', 255).nullable()
      table.timestamp('last_seen_at').nullable()
      table.timestamp('created_at').nullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.createTable('helper_files', (table) => {
      table.increments('id')
      table.string('filename', 255).notNullable().unique()
      table.integer('helper_id').unsigned().notNullable().references('id').inTable('storage_helpers')
      table.bigInteger('size').notNullable().defaultTo(0)
      table.timestamp('created_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('helper_files')
    this.schema.dropTable('storage_helpers')
  }
}
