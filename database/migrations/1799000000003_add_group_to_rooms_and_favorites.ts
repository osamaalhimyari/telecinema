import { DateTime } from 'luxon'
import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Puts rooms and favorites inside groups.
 *
 *  - rooms.group_id / rooms.created_by
 *  - favorites.group_id / favorites.user_id, and the uniqueness moves from
 *    `media_id` (one global list) to `(group_id, media_id)` (one list per group)
 *
 * Plain indexed integer columns, no DB-level foreign keys: adding an FK to an
 * existing table forces a table rebuild on sqlite. The app enforces the links.
 *
 * Existing rows have no owner, so they are moved into one "Legacy" group that
 * nobody is a member of. The admin panel assigns it an owner or moves its rooms.
 */
export default class extends BaseSchema {
  async up() {
    const roomsHasGroup = await this.db.schema.hasColumn('rooms', 'group_id')
    const favHasGroup = await this.db.schema.hasColumn('favorites', 'group_id')

    if (!roomsHasGroup) {
      this.schema.alterTable('rooms', (table) => {
        table.integer('group_id').unsigned().nullable().index()
        table.integer('created_by').unsigned().nullable().index()
      })
    }

    if (!favHasGroup) {
      this.schema.alterTable('favorites', (table) => {
        table.integer('group_id').unsigned().nullable().index()
        table.integer('user_id').unsigned().nullable()
        table.dropUnique(['media_id'])
        table.unique(['group_id', 'media_id'])
      })
    }

    this.defer(async (db) => {
      const hasRooms = await db.from('rooms').whereNull('group_id').first()
      const hasFavs = await db.from('favorites').whereNull('group_id').first()
      if (!hasRooms && !hasFavs) return

      let legacy = await db.from('watch_groups').where('is_legacy', true).first()
      if (!legacy) {
        // A formatted string, not a Date: sqlite would store a Date as a number.
        const now = DateTime.now().toFormat('yyyy-LL-dd HH:mm:ss')
        await db.table('watch_groups').insert({
          name: 'Legacy',
          owner_id: null,
          invite_code: null,
          is_legacy: true,
          created_at: now,
          updated_at: now,
        })
        legacy = await db.from('watch_groups').where('is_legacy', true).first()
      }
      await db.from('rooms').whereNull('group_id').update({ group_id: legacy.id })
      await db.from('favorites').whereNull('group_id').update({ group_id: legacy.id })
    })
  }

  async down() {
    this.schema.alterTable('favorites', (table) => {
      table.dropUnique(['group_id', 'media_id'])
      table.dropColumn('group_id')
      table.dropColumn('user_id')
      table.unique(['media_id'])
    })
    this.schema.alterTable('rooms', (table) => {
      table.dropColumn('group_id')
      table.dropColumn('created_by')
    })
  }
}
