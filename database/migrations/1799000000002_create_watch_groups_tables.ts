import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Private groups. Every room and favorite belongs to one group, and only its
 * members can see it. Named `watch_groups` because `groups` is a reserved word
 * in MySQL 8 (production runs MySQL).
 *
 * `owner_id` is null only for the "Legacy" group that holds rooms created
 * before groups existed (see the next migration); the admin assigns it.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('watch_groups', (table) => {
      table.increments('id')
      table.string('name', 60).notNullable()
      table
        .integer('owner_id')
        .nullable()
        .unsigned()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.string('invite_code', 32).nullable().unique()
      table.boolean('is_legacy').notNullable().defaultTo(false)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['owner_id'])
    })

    this.schema.createTable('watch_group_members', (table) => {
      table.increments('id')
      table
        .integer('group_id')
        .notNullable()
        .unsigned()
        .references('id')
        .inTable('watch_groups')
        .onDelete('CASCADE')
      table
        .integer('user_id')
        .notNullable()
        .unsigned()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('role', 16).notNullable().defaultTo('member') // owner | member
      table.timestamp('joined_at').notNullable()
      table.unique(['group_id', 'user_id'])
      table.index(['user_id'])
    })
  }

  async down() {
    this.schema.dropTable('watch_group_members')
    this.schema.dropTable('watch_groups')
  }
}
