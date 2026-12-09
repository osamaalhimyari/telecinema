import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Series rooms: a room can hold several episodes, added one by one. The room
 * row keeps playing the current one (`rooms.video_filename` etc.);
 * `rooms.current_episode_id` points at its episode row. No foreign key on that
 * column (it would be circular, and adding one in `alterTable` rebuilds the
 * table on SQLite) — the app keeps it consistent.
 */
export default class extends BaseSchema {
  protected tableName = 'room_episodes'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.integer('room_id').notNullable().unsigned().references('id').inTable('rooms').onDelete('CASCADE')
      table.integer('position').notNullable().defaultTo(1)
      table.string('title', 120).notNullable()
      table.string('video_filename').nullable()
      table.string('subtitle_filename').nullable()
      table.double('last_position').nullable()
      table.timestamp('created_at').nullable()
      table.index(['room_id', 'position'])
    })
    this.schema.alterTable('rooms', (table) => {
      table.integer('current_episode_id').unsigned().nullable()
    })
  }

  async down() {
    this.schema.alterTable('rooms', (table) => {
      table.dropColumn('current_episode_id')
    })
    this.schema.dropTable(this.tableName)
  }
}
