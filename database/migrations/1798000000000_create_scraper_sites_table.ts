import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Creates `scraper_sites` — the admin-managed source urls every scraped
 * provider walks.
 *
 * Deliberately **not** topcinema-specific. Each row names the `provider` whose
 * scraper owns it, so one table and one admin screen serve every current and
 * future source; adding a provider means writing its scraper and registering a
 * key, not another table + CRUD + view.
 *
 * These sites rotate their serving subdomain (`web4.` → `web5.` → …) every few
 * weeks and occasionally move brand domain entirely. That used to mean editing
 * a hardcoded list in the app's `endpoints.dart` and shipping a new build, so a
 * rotation broke the feature for everyone until they updated. Holding the list
 * here lets an admin paste the new mirror and have every client pick it up on
 * their next request.
 *
 * Rows are tried in `sort_order` when no specific mirror is pinned. `is_active`
 * retires a dead mirror without losing the url — mirrors tend to come back, so
 * deleting is rarely what you want.
 *
 * The list doubles as each scraper's allow-list: a client may hand back a page
 * url to parse, and only urls belonging to that provider's configured sites are
 * ever fetched, so the parameter can't be pointed at an arbitrary host.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('scraper_sites', (table) => {
      table.increments('id').notNullable()
      table.string('provider', 40).notNullable() // scraper key, e.g. `topcinema`
      table.string('label').nullable() // optional admin-facing name
      table.string('url').notNullable() // origin only, no trailing slash
      table.boolean('is_active').notNullable().defaultTo(true)
      table.integer('sort_order').notNullable().defaultTo(0) // try order
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      // The same url may legitimately serve two providers, so uniqueness is
      // per-provider rather than global.
      table.unique(['provider', 'url'])
      table.index(['provider', 'is_active', 'sort_order'])
    })

    this.defer(async (db) => {
      // Seed the mirrors the app shipped hardcoded, so the feature keeps working
      // the moment this migration lands and the admin starts from a known-good
      // list rather than an empty table.
      //
      // A plain `new Date()` is written by better-sqlite3 as a unix number,
      // which Lucid's `@column.dateTime` then refuses to read back ("number
      // cannot be formatted"). A `YYYY-MM-DD HH:mm:ss` string is understood by
      // both SQLite and MySQL, so the seed reads back correctly on either
      // connection.
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
      await db.table('scraper_sites').multiInsert([
        {
          provider: 'topcinema',
          label: 'Direct link 1',
          url: 'https://web5.topcinema.fan',
          is_active: true,
          sort_order: 0,
          created_at: now,
          updated_at: now,
        },
        {
          provider: 'topcinema',
          label: 'Direct link 2',
          url: 'https://topcinemaa.com',
          is_active: true,
          sort_order: 1,
          created_at: now,
          updated_at: now,
        },
      ])
    })
  }

  async down() {
    this.schema.dropTable('scraper_sites')
  }
}
