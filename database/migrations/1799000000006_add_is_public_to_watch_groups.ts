import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Public groups: any signed-in user can see them in the "Public groups" list
 * and join with one click (no invite). Off by default; the owner switches it
 * on. The legacy group is never public.
 */
export default class extends BaseSchema {
  async up() {
    if (await this.db.schema.hasColumn('watch_groups', 'is_public')) return
    this.schema.alterTable('watch_groups', (table) => {
      table.boolean('is_public').notNullable().defaultTo(false).index()
    })
  }

  async down() {
    // Caution on sqlite (local dev only): dropping a column rebuilds the table,
    // and the ON DELETE CASCADE from watch_group_members then empties the
    // memberships. Back up tmp/db.sqlite3 first. MySQL is not affected.
    this.schema.alterTable('watch_groups', (table) => {
      table.dropIndex(['is_public'])
      table.dropColumn('is_public')
    })
  }
}
