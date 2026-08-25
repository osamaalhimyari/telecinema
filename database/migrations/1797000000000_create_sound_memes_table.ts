import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Creates `sound_memes` — the shared soundboard library.
 *
 * Deliberately **not** tied to a room. A meme uploaded during one room stays in
 * the library afterwards, so the same clips are there the next time anyone
 * plays: rooms come and go, the board does not. Clients cache the audio on
 * device and may clear that cache freely; the server copy is what lets them
 * fetch it back the moment someone presses it again.
 *
 * `checksum` is a SHA-256 of the audio bytes and is unique: re-uploading the
 * same sound returns the existing row instead of duplicating the file. The
 * stored `filename` is derived from that checksum, which makes every file
 * immutable and safe to serve with a one-year cache header.
 *
 * `created_by` holds the uploader's `X-Device-Id` (there are no accounts) and
 * exists purely so the admin panel can attribute a clip. Deletion is
 * admin-only — clients can never remove someone else's meme.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('sound_memes', (table) => {
      table.increments('id').notNullable()
      table.string('name').notNullable() // display label on the board
      table.string('filename').notNullable() // stored under storage/memes/
      table.string('mime').notNullable()
      table.integer('file_size').notNullable()
      table.integer('duration_ms').notNullable() // used to lay out the board
      table.string('checksum', 64).notNullable().unique() // SHA-256, dedupes uploads
      table.string('created_by').nullable() // uploader's device id
      table.string('created_by_name').nullable() // uploader's display name, at upload time
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.index(['created_at'])
    })

    this.defer(async (db) => {
      // Meme names are user-supplied and routinely contain emoji, which MySQL's
      // older default charset (utf8mb3) cannot store. Same guard as the emoji
      // catalogue migration; SQLite has no such concept, hence the try/catch.
      if (db.dialect.name === 'mysql') {
        try {
          await db.rawQuery(
            'ALTER TABLE sound_memes CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_bin'
          )
        } catch {
          // Already utf8mb4, or the account lacks ALTER — an upload with emoji in
          // its name will surface the problem far more clearly than a hard fail.
        }
      }
    })
  }

  async down() {
    this.schema.dropTable('sound_memes')
  }
}
