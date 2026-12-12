import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `stream` rooms play a direct link from another site (`external_url`).
 *  - stream_kind:    mp4 | hls
 *  - stream_source:  the source script key, null for a pasted link
 *  - stream_ref:     JSON the script needs to get a fresh link when it expires
 *  - stream_headers: JSON headers the site needs (Referer…); set = relayed
 *  - stream_relay:   true = viewers play it through /ext/:slug (the link needs
 *                    headers or is bound to the server's IP); false = direct
 */
export default class extends BaseSchema {
  protected tableName = 'rooms'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('stream_kind', 8).nullable()
      table.string('stream_source', 64).nullable()
      table.text('stream_ref').nullable()
      table.text('stream_headers').nullable()
      table.boolean('stream_relay').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('stream_kind')
      table.dropColumn('stream_source')
      table.dropColumn('stream_ref')
      table.dropColumn('stream_headers')
      table.dropColumn('stream_relay')
    })
  }
}
