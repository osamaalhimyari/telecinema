import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Release alerts: a new episode of a favorited series (TVmaze) or a favorited
 * movie's release day (Cinemeta), checked every 2 hours.
 *
 * - `release_alerts`: one row per title + item (`S01E05`, `released`,
 *   `digital`) — claimed before sending, so each episode / release is
 *   notified once, even with a restart or a second server process. `day` is
 *   the day it was found. Listed in the admin
 *   and in the app's bell.
 * - `release_mutes`: titles a user turned off (kept on the server).
 * - `release_topic_subs`: the FCM topics each device token is registered to,
 *   so the server can add / remove registrations instead of looping devices.
 * - `release_shows`: IMDb id → TVmaze show id cache.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('release_alerts', (table) => {
      table.increments('id')
      table.string('media_id', 32).notNullable().index()
      table.string('media_type', 10).notNullable()
      table.string('title', 255).notNullable()
      table.string('item_key', 32).notNullable()
      table.string('item_name', 255).nullable()
      table.text('image').nullable()
      table.timestamp('released_at').nullable()
      table.string('day', 10).notNullable()
      table.string('status', 16).notNullable().defaultTo('pending')
      table.integer('devices').notNullable().defaultTo(0)
      table.timestamp('created_at').notNullable()
      table.unique(['media_id', 'item_key'])
    })
    this.schema.createTable('release_mutes', (table) => {
      table.increments('id')
      table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.string('media_id', 32).notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['user_id', 'media_id'])
    })
    this.schema.createTable('release_topic_subs', (table) => {
      table.increments('id')
      table.string('token', 512).notNullable()
      table.string('topic', 128).notNullable().index()
      table.unique(['token', 'topic'])
    })
    this.schema.createTable('release_shows', (table) => {
      table.string('media_id', 32).primary()
      table.integer('tvmaze_id').nullable()
      table.timestamp('checked_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('release_shows')
    this.schema.dropTable('release_topic_subs')
    this.schema.dropTable('release_mutes')
    this.schema.dropTable('release_alerts')
  }
}
