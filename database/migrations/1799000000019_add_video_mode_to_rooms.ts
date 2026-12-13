import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * How an empty room gets its videos, chosen when it is created:
 *  - video_mode: stream | download | null
 * `stream` stays for the room's whole life: every video added later (also
 * after "delete the video, keep the room") is streamed. Null = no choice
 * (rooms made before this, or rooms that were never empty).
 */
export default class extends BaseSchema {
  protected tableName = 'rooms'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('video_mode', 8).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('video_mode')
    })
  }
}
