import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * What each user watched: one small row per user + group + title + episode.
 *
 * It is a log, not a link: no foreign keys, so a row stays when the room, the
 * group or the episode is deleted. Watching the same thing again only moves
 * `last_watched_at` (the unique index stops a second row), also when the room
 * was deleted and made again.
 *
 *  - title_key: the IMDb id when the room has one, else the folded name
 *  - episode:   the episode title (`S1E1 (Pilot)`); '' for a movie
 * Every key column is NOT NULL: NULLs never collide in a unique index.
 */
export default class extends BaseSchema {
  protected tableName = 'watch_history'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.integer('user_id').unsigned().notNullable()
      table.integer('group_id').unsigned().notNullable().defaultTo(0)
      table.string('title_key', 80).notNullable()
      table.string('episode', 120).notNullable().defaultTo('')
      table.string('title', 160).notNullable()
      table.timestamp('first_watched_at').notNullable()
      table.timestamp('last_watched_at').notNullable()
      table.unique(['user_id', 'group_id', 'title_key', 'episode'])
      table.index(['user_id', 'last_watched_at'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
