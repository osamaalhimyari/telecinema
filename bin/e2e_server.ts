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
      // Optional website sign-in for browser tests: E2E_WEB_LOGIN=1 makes the
      // Google check of THIS test process accept the credential
      // "e2e-web-login-<name>" as the test identity <name>@test.local, and puts
      // that account in the test group. Never part of the real server.
      if (process.env.E2E_WEB_LOGIN) {
        const { OAuth2Client } = await import('google-auth-library')
        ;(OAuth2Client.prototype as any).verifyIdToken = async function (options: { idToken: string }) {
          const m = /^e2e-web-login-([a-z0-9]{2,20})$/.exec(String(options.idToken))
          if (!m) throw new Error('e2e: credential not recognised')
          const payload = {
            iss: 'https://accounts.google.com',
            sub: `e2e-web-${m[1]}`,
            email: `${m[1]}@test.local`,
            email_verified: true,
            name: `Web ${m[1]}`,
            picture: null,
          }
          return { getPayload: () => payload }
        }
        console.log('[e2e] website sign-in: POST /auth/google { credential: "e2e-web-login-<name>" }')
      }
      // Optional stand-in for Gemini: E2E_FAKE_GEMINI=1 gives THIS test process
      // a made-up key and answers Moby's requests itself, saying what it was
      // sent, so nothing leaves the machine. Never part of the real server.
      if (process.env.E2E_FAKE_GEMINI) {
        const { saveSetting } = await import('#services/app_settings')
        await saveSetting('moby', 'api_key', 'e2e-not-a-real-key')
        const realFetch = globalThis.fetch
        globalThis.fetch = (async (input: any, init?: any) => {
          const url = String(input?.url ?? input)
          if (!url.startsWith('https://generativelanguage.googleapis.com/')) return realFetch(input, init)
          const parts = JSON.parse(String(init?.body)).contents[0].parts
          const asked = /<request>([\s\S]*)<\/request>/.exec(parts[0].text)?.[1] ?? ''
          const files = parts.slice(1).map((p: any) => p.inline_data.mime_type).join(', ')
          const time = /Playing now at (\S+)/.exec(parts[0].text)?.[1] ?? 'no time'
          const text = `[test answer] asked: ${asked} | time: ${time} | files: ${files || 'none'}`
          return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 })
        }) as typeof fetch
        console.log('[e2e] Gemini is faked in this process')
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
