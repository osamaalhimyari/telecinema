import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Chat messages and reactions stamped with the movie time they happened at, so
 * a later viewer can replay them at the same moments. `episode_id` is the
 * room's episode at the time (null for a room without episodes).
 */
export default class extends BaseSchema {
  protected tableName = 'room_events'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.integer('room_id').notNullable().unsigned().references('id').inTable('rooms').onDelete('CASCADE')
      table.integer('user_id').nullable().unsigned().references('id').inTable('users').onDelete('SET NULL')
      table.string('name', 64).notNullable()
      table.string('kind', 10).notNullable()
      table.string('body', 500).notNullable()
      table.double('video_time').notNullable().defaultTo(0)
      table.integer('episode_id').unsigned().nullable()
      table.timestamp('created_at').nullable()
      table.index(['room_id', 'episode_id', 'video_time'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
