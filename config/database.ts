import env from '#start/env'
import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/lucid'

/**
 * SQLITE_FILE (optional, relative to the app root) moves the sqlite database
 * to another file. The test suite sets it to `tmp/test.sqlite3` so it never
 * touches the local dev database. Unset: `tmp/db.sqlite3`, as always.
 */
const sqliteFile = env.get('SQLITE_FILE')

/**
 * Tests may only ever run on their own sqlite file — never on MySQL (the live
 * service) and never on the local dev database. Checked here, when the config
 * is read, so nothing can open a connection first. See tests/README.md.
 */
if (process.env.NODE_ENV === 'test') {
  const connection = env.get('DB_CONNECTION', 'sqlite')
  if (connection !== 'sqlite' || !sqliteFile || /(^|[\\/])db\.sqlite3$/.test(sqliteFile)) {
    throw new Error(
      `Refusing to run tests: DB_CONNECTION=${connection}, SQLITE_FILE=${sqliteFile ?? '(unset)'}. ` +
        'Tests need DB_CONNECTION=sqlite and SQLITE_FILE=tmp/test.sqlite3 (see .env.test).'
    )
  }
}

const dbConfig = defineConfig({
  /**
   * Default connection. Switchable via DB_CONNECTION (sqlite | mysql).
   * Defaults to sqlite for local dev; set DB_CONNECTION=mysql in production
   * (e.g. on MonsterASP, which provides a remotely-reachable MySQL server).
   */
  connection: env.get('DB_CONNECTION', 'sqlite'),

  /**
   * Pretty-print SQL debug output in development logs.
   */
  prettyPrintDebugQueries: true,

  connections: {
    /**
     * SQLite connection (better-sqlite3). The database is a single file at
     * tmp/db.sqlite3 (or SQLITE_FILE). Used for local dev / Render.
     */
    sqlite: {
      client: 'better-sqlite3',
      connection: {
        filename: sqliteFile ? app.makePath(sqliteFile) : app.tmpPath('db.sqlite3'),
      },
      useNullAsDefault: true,
      migrations: {
        naturalSort: true,
        paths: ['database/migrations'],
      },
      /**
       * Emit SQL queries to the logger in development.
       */
      debug: app.inDev,
    },

    /**
     * MySQL connection (mysql2). Used on MonsterASP. No native binary, so it
     * avoids the better-sqlite3 ERR_DLOPEN_FAILED arch mismatch. Run migrations
     * locally against the remote DB — there is no CLI on the host.
     */
    mysql: {
      client: 'mysql2',
      connection: {
        host: env.get('DB_HOST', '127.0.0.1'),
        port: env.get('DB_PORT', 3306),
        user: env.get('DB_USER', 'root'),
        password: env.get('DB_PASSWORD', ''),
        database: env.get('DB_DATABASE'),
      },
      migrations: {
        naturalSort: true,
        paths: ['database/migrations'],
      },
      debug: app.inDev,
    },
  },
})

export default dbConfig
