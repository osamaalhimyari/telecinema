import { BaseSchema } from '@adonisjs/lucid/schema'

/** "Who's coming" answers for a room: one row per room and person. */
export default class extends BaseSchema {
  protected tableName = 'room_rsvps'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.integer('room_id').notNullable().unsigned().references('id').inTable('rooms').onDelete('CASCADE')
      table.integer('user_id').notNullable().unsigned().references('id').inTable('users').onDelete('CASCADE')
      table.string('answer', 10).notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['room_id', 'user_id'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
