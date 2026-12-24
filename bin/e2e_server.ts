/*
|--------------------------------------------------------------------------
| Local server for testing the phone app (emulator), on its own database
|--------------------------------------------------------------------------
|
| Starts the HTTP server on a private sqlite file (tmp/e2e.sqlite3), runs the
| migrations on it, makes one test account with a group, and prints an API
| token for it. The app's debug build signs in with that token:
|
|   flutter run --dart-define=TC_TEST_SERVER=http://10.0.2.2:3344 --dart-define=TC_TEST_TOKEN=<token>
|
| Never touches the database in `.env`: it refuses to start unless it is on
| sqlite and on that file. Run it with:
|
|   node --import=@poppinss/ts-exec bin/e2e_server.ts
*/

process.env.NODE_ENV = 'test'
process.env.DB_CONNECTION = 'sqlite'
process.env.SQLITE_FILE = 'tmp/e2e.sqlite3'
process.env.PORT = process.env.E2E_PORT || '3344'
process.env.HOST = '127.0.0.1'
process.env.LOG_LEVEL = 'info'

await import('reflect-metadata')
const { resolve } = await import('node:path')
const { Ignitor, prettyPrintError } = await import('@adonisjs/core')

const APP_ROOT = new URL('../', import.meta.url)

const IMPORTER = (filePath: string) => {
  if (filePath.startsWith('./') || filePath.startsWith('../')) {
    return import(new URL(filePath, APP_ROOT).href)
  }
  return import(filePath)
}

new Ignitor(APP_ROOT, { importer: IMPORTER })
  .tap((app) => {
    app.booting(async () => {
      await import('#start/env')
    })
    app.ready(async () => {
      // The resolved config, checked before anything is opened.
      const database = app.config.get<any>('database')
      const name = String(database?.connection)
      const file = resolve(String(database?.connections?.[name]?.connection?.filename ?? ''))
      if (name !== 'sqlite' || file !== resolve(app.makePath('tmp/e2e.sqlite3'))) {
        console.error(`[e2e] REFUSING TO START: connection=${name} file=${file}`)
        process.exit(1)
      }
      const { MigrationRunner } = await import('@adonisjs/lucid/migration')
      const db = await app.container.make('lucid.db')
      const migrator = new MigrationRunner(db, app, { direction: 'up', connectionName: 'sqlite' })
      await migrator.run()
      if (migrator.error) throw migrator.error

      const { default: User } = await import('#models/user')
      const { default: Group } = await import('#models/group')
      const { createGroup } = await import('#services/access')
      const email = 'tester@test.local'
      let user = await User.findBy('email', email)
      if (!user) {
        user = await User.create({ email, fullName: 'Test User', googleSub: 'sub-e2e', password: 'e2e-not-used' })
      }
      if (!(await Group.query().where('ownerId', user.id).first())) await createGroup('Test group', user)
      // Optional admin for the dashboard pages (/admin): E2E_ADMIN_PASSWORD=...
      // makes admin@test.local with that password, in this test database only.
      if (process.env.E2E_ADMIN_PASSWORD) {
        const { default: Admin } = await import('#models/admin')
        await Admin.updateOrCreate(
          { email: 'admin@test.local' },
          { email: 'admin@test.local', password: process.env.E2E_ADMIN_PASSWORD }
        )
        console.log('[e2e] admin: admin@test.local')
      }
      const token = await User.accessTokens.create(user, ['*'], { expiresIn: '30 days' })
      console.log(`[e2e] database: ${file}`)
      console.log(`[e2e] account: ${email} (id ${user.id})`)
      console.log(`[e2e] TOKEN=${token.value!.release()}`)
      console.log(`[e2e] USER=${JSON.stringify({ id: user.id, name: user.fullName, email })}`)
    })
    app.listen('SIGTERM', () => app.terminate())
  })
  .httpServer()
  .start()
  .catch((error) => {
    process.exitCode = 1
    prettyPrintError(error)
  })
