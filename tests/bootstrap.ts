import { resolve } from 'node:path'
import { rm, mkdir } from 'node:fs/promises'
import { assert } from '@japa/assert'
import { ApiClient, apiClient } from '@japa/api-client'
import app from '@adonisjs/core/services/app'
import type { Config } from '@japa/runner/types'
import { browserClient } from '@japa/browser-client'
import { pluginAdonisJS } from '@japa/plugin-adonisjs'
import { dbAssertions } from '@adonisjs/lucid/plugins/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { authBrowserClient } from '@adonisjs/auth/plugins/browser_client'
import { sessionBrowserClient } from '@adonisjs/session/plugins/browser_client'

/**
 * This file is imported by the "bin/test.ts" entrypoint file
 */

/*
|--------------------------------------------------------------------------
| Safety guard — tests may only run on their own sqlite file
|--------------------------------------------------------------------------
|
| `.env` on a developer machine can point at the live MySQL database, and
| tmp/db.sqlite3 is the local dev database. The suite deletes and re-creates
| its database on every run, so it must never be either of those.
|
| Checked here from the RESOLVED config (what Lucid will really use), when
| this file is imported — before any hook, migration or test, and without
| opening a connection. bin/test.ts forces the two variables and
| config/database.ts checks them too; this is the last line.
*/
const TEST_DB_FILE = resolve(app.makePath('tmp/test.sqlite3'))

function assertSafeDatabase(): string {
  const database = app.config.get<any>('database')
  const name = String(database?.connection)
  const connection = database?.connections?.[name]
  const client = String(connection?.client)
  const filename = resolve(String(connection?.connection?.filename ?? ''))
  const summary =
    `NODE_ENV=${process.env.NODE_ENV} connection=${name} client=${client} file=${filename} ` +
    `(unused mysql host=${database?.connections?.mysql?.connection?.host})`

  const problems: string[] = []
  if (process.env.NODE_ENV !== 'test') problems.push('NODE_ENV is not "test"')
  if (name !== 'sqlite') problems.push(`the default connection is "${name}", not "sqlite"`)
  if (client !== 'better-sqlite3') problems.push(`the client is "${client}", not better-sqlite3`)
  if (filename !== TEST_DB_FILE) problems.push(`the sqlite file is not ${TEST_DB_FILE}`)
  if (problems.length) {
    console.error(`\n[tests] REFUSING TO RUN: ${problems.join('; ')}.\n[tests] ${summary}\n`)
    process.exit(1)
  }
  return summary
}

const guardSummary = assertSafeDatabase()
console.log(`[tests] database guard OK: ${guardSummary}`)

/** `TEST_DB_DRY_RUN=1 node ace test` — print what would be used and stop. */
if (process.env.TEST_DB_DRY_RUN === '1') {
  console.log('[tests] dry run: nothing was opened, migrated or tested.')
  process.exit(0)
}

/**
 * Every test request asks for JSON, exactly like the app does
 * (`Accept: application/json`). Without it a validation error is answered the
 * website way — a redirect back with flashed errors — instead of 422 JSON.
 */
ApiClient.setup((request) => {
  request.header('accept', 'application/json')
})

/**
 * Configure Japa plugins in the plugins array.
 * Learn more - https://japa.dev/docs/runner-config#plugins-optional
 */
export const plugins: Config['plugins'] = [
  assert(),
  apiClient(),
  pluginAdonisJS(app),
  dbAssertions(app),
  browserClient({ runInSuites: ['browser'] }),
  sessionBrowserClient(app),
  authBrowserClient(app),
]

/**
 * A fresh database for every run: delete the test file, then run every
 * migration on it. Migrations run in this process on the `sqlite` connection
 * (never through `node ace migration:run`, which reads `.env` and rewrites
 * database/schema.ts).
 */
async function freshDatabase() {
  assertSafeDatabase()
  await mkdir(app.tmpPath(), { recursive: true })
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await rm(TEST_DB_FILE + suffix, { force: true })
  }
  const { MigrationRunner } = await import('@adonisjs/lucid/migration')
  const db = await app.container.make('lucid.db')
  const migrator = new MigrationRunner(db, app, { direction: 'up', connectionName: 'sqlite' })
  await migrator.run()
  if (migrator.error) throw migrator.error
}

/**
 * Configure lifecycle function to run before and after all the
 * tests.
 *
 * The setup functions are executed before all the tests
 * The teardown functions are executed after all the tests
 */
export const runnerHooks: Required<Pick<Config, 'setup' | 'teardown'>> = {
  setup: [
    freshDatabase,
    async () => {
      const { installGoogleFake, removeTestFiles } = await import('#tests/helpers')
      installGoogleFake()
      await removeTestFiles()
    },
  ],
  teardown: [
    async () => {
      const { closeSockets, removeTestFiles } = await import('#tests/helpers')
      await closeSockets()
      await removeTestFiles()
    },
  ],
}

/**
 * Configure suites by tapping into the test suite instance.
 * Learn more - https://japa.dev/docs/test-suites#lifecycle-hooks
 */
export const configureSuite: Config['configureSuite'] = (suite) => {
  if (['browser', 'functional', 'e2e'].includes(suite.name)) {
    return suite.setup(() => testUtils.httpServer().start())
  }
}
