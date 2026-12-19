import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * devices: every phone (app) and browser (website) that used the site while
 * Settings → Devices is on, with the admin's decision for it.
 *
 *  - device_key: `app:<id the app sends>` or `web:<id from the tc_dev cookie>`.
 *  - code: short code shown on the device's "waiting" screen, so the admin can
 *    tell which row it is.
 *  - status: `new` (no decision: follows the default), `approved`, `blocked`.
 *
 * Adds only.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('devices', (table) => {
      table.increments('id')
      table.string('device_key', 100).notNullable().unique()
      table.string('code', 8).notNullable().index()
      table.string('kind', 10).notNullable()
      table.string('name', 120).nullable()
      table.string('status', 10).notNullable().defaultTo('new')
      table.integer('user_id').unsigned().nullable()
      table.string('last_ip', 45).nullable()
      table.timestamp('last_seen_at').nullable()
      table.timestamp('created_at').nullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('devices')
  }
}
