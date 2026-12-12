import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `sources` — the link sources (scrapers) shown as buttons on a title page.
 *
 * Each row points at a script: `version = 0` is the copy shipped in the repo
 * under `resources/sources/<key>/`, `version >= 1` is an admin upload stored
 * under `storage/sources/<key>/v<version>/`. Adding a source is a row + a
 * script file; nothing in the code names a source. `scraper_sites` keeps the
 * mirror urls, keyed by `provider = sources.key`.
 */
export default class extends BaseSchema {
  protected tableName = 'sources'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.string('key', 40).notNullable().unique()
      table.string('name_en', 60).notNullable()
      table.string('name_ar', 60).notNullable()
      table.string('icon', 30).notNullable().defaultTo('link')
      table.boolean('supports_movies').notNullable().defaultTo(true)
      table.boolean('supports_series').notNullable().defaultTo(false)
      // JSON list of extra hosts the script may fetch; null = the script's own meta.hosts.
      table.text('hosts').nullable()
      table.integer('version').notNullable().defaultTo(0)
      table.boolean('is_active').notNullable().defaultTo(true)
      table.integer('sort_order').notNullable().defaultTo(0)
      table.text('last_error').nullable()
      table.timestamp('last_error_at').nullable()
      table.timestamp('last_ok_at').nullable()
      table.timestamp('deleted_at').nullable()
      table.timestamp('created_at').nullable()
      table.timestamp('updated_at').nullable()
    })

    // The sources that used to be hardcoded, now shipped as scripts.
    this.defer(async (db) => {
      // A string, not a Date: better-sqlite3 would store a number Lucid can't read back.
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
      const row = (key: string, en: string, ar: string, icon: string, series: boolean, order: number) => ({
        key,
        name_en: en,
        name_ar: ar,
        icon,
        supports_movies: true,
        supports_series: series,
        hosts: null,
        version: 0,
        is_active: true,
        sort_order: order,
        created_at: now,
        updated_at: now,
      })
      await db.table(this.tableName).multiInsert([
        row('torrents', 'Torrent', 'تورنت', 'magnet', true, 0),
        row('topcinema', 'Direct download', 'تحميل مباشر', 'download', true, 1),
        row('iwaatch', 'Direct link', 'رابط مباشر', 'link', false, 2),
        row('egybest', 'EgyBest', 'EgyBest', 'play', true, 3),
      ])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
