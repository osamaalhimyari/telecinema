import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 *  - media_helpers: separate small servers that pass room cameras and live
 *    voice between members (address, encrypted key, last status).
 *  - storage_helpers.traffic_days: traffic per day the helper reports, for the
 *    line chart (JSON text).
 *  - backup_runs: one row per run of the database backup.
 *
 * Adds only.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('media_helpers', (table) => {
      table.increments('id')
      table.string('name', 80).notNullable()
      table.string('url', 255).notNullable()
      table.text('secret').notNullable()
      table.boolean('enabled').notNullable().defaultTo(true)
      table.string('version', 20).nullable()
      table.integer('rooms_count').nullable()
      table.integer('connections_count').nullable()
      table.bigInteger('bytes_per_sec').nullable()
      table.string('traffic_month', 7).nullable()
      table.bigInteger('in_month_bytes').nullable()
      table.bigInteger('out_month_bytes').nullable()
      table.bigInteger('in_total_bytes').nullable()
      table.bigInteger('out_total_bytes').nullable()
      table.text('traffic_days', 'longtext').nullable()
      table.string('last_error', 255).nullable()
      table.timestamp('last_seen_at').nullable()
      table.timestamp('created_at').nullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.alterTable('storage_helpers', (table) => {
      table.text('traffic_days', 'longtext').nullable()
    })

    this.schema.createTable('backup_runs', (table) => {
      table.increments('id')
      table.string('trigger', 20).notNullable()
      table.boolean('ok').notNullable().defaultTo(false)
      table.integer('tables_count').nullable()
      table.bigInteger('rows_count').nullable()
      table.integer('seconds').nullable()
      table.string('error', 500).nullable()
      table.timestamp('started_at').nullable()
      table.timestamp('finished_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('backup_runs')
    this.schema.alterTable('storage_helpers', (table) => {
      table.dropColumn('traffic_days')
    })
    this.schema.dropTable('media_helpers')
  }
}
