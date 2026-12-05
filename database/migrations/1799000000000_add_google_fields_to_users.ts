import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Google sign-in fields on `users`. Every app user signs in with Google; the
 * stable Google account id (`sub`) is the login key. `password` stays NOT NULL
 * (changing nullability rebuilds the table on sqlite) — Google users get a
 * random hash nobody knows.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  private columns = ['google_sub', 'avatar_url', 'is_blocked', 'last_login_at']

  async up() {
    const missing: string[] = []
    for (const col of this.columns) {
      if (!(await this.db.schema.hasColumn(this.tableName, col))) missing.push(col)
    }
    if (missing.length === 0) return

    this.schema.alterTable(this.tableName, (table) => {
      if (missing.includes('google_sub')) table.string('google_sub', 64).nullable().unique()
      if (missing.includes('avatar_url')) table.string('avatar_url', 1024).nullable()
      if (missing.includes('is_blocked')) table.boolean('is_blocked').notNullable().defaultTo(false)
      if (missing.includes('last_login_at')) table.timestamp('last_login_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropUnique(['google_sub'])
      table.dropColumn('google_sub')
      table.dropColumn('avatar_url')
      table.dropColumn('is_blocked')
      table.dropColumn('last_login_at')
    })
  }
}
