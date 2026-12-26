import { test } from '@japa/runner'
import { JWT } from 'google-auth-library'
import Source from '#models/source'
import { saveSetting } from '#services/app_settings'
import { checkSources, resetSourceHealth, runDueSourceCheck } from '#services/source_health'
import { makeUser, uniq } from '#tests/helpers'

/*
| The scheduled health check of the link sources. No script runs here and no
| site is called: each test gives the check its own runner. Firebase is faked
| the same way as in push_room_created.spec.ts.
*/

const realFetch = globalThis.fetch
const realToken = JWT.prototype.getAccessToken
let pushes: { token: string; title: string }[] = []

async function source(fields: Partial<Source> = {}) {
  const key = `zztest${uniq()}`
  return Source.create({
    key,
    nameEn: `Test ${key}`,
    nameAr: key,
    icon: 'film',
    supportsMovies: true,
    supportsSeries: false,
    version: 0,
    isActive: true,
    sortOrder: 999,
    ...fields,
  } as any)
}

test.group('Source health check', (group) => {
  let made: Source[] = []
  let wasActive: number[] = []

  group.setup(async () => {
    // Only this test's sources are checked: the real ones are switched off for the run.
    wasActive = (await Source.query().where('is_active', true)).map((r) => r.id)
    if (wasActive.length) await Source.query().whereIn('id', wasActive).update({ is_active: false })
    await saveSetting('notifications', 'enabled', 'true')
    await saveSetting(
      'notifications',
      'service_account',
      JSON.stringify({ project_id: 'zztest', client_email: 'zztest@zztest.iam.gserviceaccount.com', private_key: 'zztest' })
    )
    JWT.prototype.getAccessToken = async () => ({ token: 'zztest-access-token' }) as any
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input?.url ?? input)
      if (!url.startsWith('https://fcm.googleapis.com/')) return realFetch(input, init)
      const message = JSON.parse(String(init?.body)).message
      pushes.push({ token: message.token, title: message.notification?.title ?? message.data?.title ?? '' })
      return new Response(JSON.stringify({ name: 'ok' }), { status: 200 })
    }) as typeof fetch
  })
  group.teardown(async () => {
    globalThis.fetch = realFetch
    JWT.prototype.getAccessToken = realToken
    for (const key of ['enabled', 'service_account']) await saveSetting('notifications', key, null)
    for (const key of ['alert_emails', 'enabled', 'every_hours']) await saveSetting('source_health', key, null)
    if (wasActive.length) await Source.query().whereIn('id', wasActive).update({ is_active: true })
  })
  group.each.setup(() => {
    pushes = []
    made = []
    resetSourceHealth()
    return async () => {
      for (const row of made) await row.delete()
    }
  })

  test('a working source is marked OK; a failing or empty one gets its error; off sources are skipped', async ({ assert }) => {
    const good = await source()
    const empty = await source()
    const broken = await source()
    const off = await source({ isActive: false } as any)
    made.push(good, empty, broken, off)
    const asked: string[] = []

    const results = await checkSources(async (key, query) => {
      asked.push(`${key}:${query.title}:${query.imdbId}`)
      if (key === good.key) return [{ url: 'https://example.test/v.mp4' }]
      if (key === empty.key) return { links: [] }
      throw new Error('site layout changed')
    })

    assert.deepEqual(asked, [good, empty, broken].map((r) => `${r.key}:Inception:tt1375666`))
    assert.deepEqual(results.map((r) => r.ok), [true, false, false])
    await Promise.all([good, empty, broken, off].map((r) => r.refresh()))
    assert.isNull(good.lastError)
    assert.isNotNull(good.lastOkAt)
    assert.equal(empty.lastError, 'health check: nothing found for the test title')
    assert.equal(broken.lastError, 'health check: site layout changed')
    assert.isNull(off.lastOkAt)
  })

  test('a source that breaks sends one notification to the accounts in Settings, not one per check', async ({ client, assert }) => {
    const admin = await makeUser()
    const other = await makeUser()
    const fcm = `zztest-fcm-${uniq()}`
    ;(await client.post('/api/push/register').bearerToken(admin.token).json({ token: fcm, platform: 'android' })).assertStatus(200)
    ;(await client.post('/api/push/register').bearerToken(other.token).json({ token: `zztest-fcm-${uniq()}`, platform: 'android' })).assertStatus(200)
    await saveSetting('source_health', 'alert_emails', admin.user.email)
    const row = await source()
    made.push(row)

    let works = true
    const run = async () => {
      if (!works) throw new Error('down')
      return [{ url: 'x' }]
    }
    assert.isFalse((await checkSources(run))[0].broke)
    assert.lengthOf(pushes, 0)

    works = false
    assert.isTrue((await checkSources(run))[0].broke)
    assert.deepEqual(pushes.map((p) => p.token), [fcm])

    // Still down at the next check: already told.
    assert.isFalse((await checkSources(run))[0].broke)
    assert.lengthOf(pushes, 1)

    // Fixed, then broken again: told again.
    works = true
    await checkSources(run)
    works = false
    await checkSources(run)
    assert.lengthOf(pushes, 2)
  })

  test('the scheduler runs it only when it is on and its period has passed', async ({ assert }) => {
    await saveSetting('source_health', 'enabled', 'false')
    assert.isFalse(await runDueSourceCheck())
    await saveSetting('source_health', 'enabled', 'true')
    await saveSetting('source_health', 'every_hours', '6')
    const start = Date.now()
    assert.isTrue(await runDueSourceCheck(start))
    assert.isFalse(await runDueSourceCheck(start + 5 * 3_600_000))
    assert.isTrue(await runDueSourceCheck(Date.now() + 7 * 3_600_000))
  })
})
