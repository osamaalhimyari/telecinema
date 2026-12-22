import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The title of a series room's first video (e.g. `S1E1 (Pilot)`), kept apart
 * from the room's name (the show: `Breaking Bad`):
 *  - episode_title: string | null
 * Filled when the room is created (see Room.splitEpisodeTitle). Null for
 * movies, and for rooms made before this (their name still carries the number).
 */
export default class extends BaseSchema {
  protected tableName = 'rooms'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('episode_title', 200).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('episode_title')
    })
  }
}
