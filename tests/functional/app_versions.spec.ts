import { test } from '@japa/runner'
import { mkdir, writeFile } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import AppVersion from '#models/app_version'
import { TEST_PREFIX, uniq } from '#tests/helpers'

const apkPath = (name: string) => app.makePath('storage/apks', name)

/**
 * Stores a dummy APK of [size] bytes under storage/apks. The name starts with
 * the test prefix, so the run's teardown (`removeTestFiles`) deletes it.
 */
async function apk(label: string, size: number): Promise<{ fileName: string; fileSize: number }> {
  const fileName = `${TEST_PREFIX}-${uniq()}-${label}.apk`
  await mkdir(app.makePath('storage/apks'), { recursive: true })
  await writeFile(apkPath(fileName), Buffer.alloc(size, label.charCodeAt(0)))
  return { fileName, fileSize: size }
}

/**
 * A build row. With `splits`, the row also carries one APK per CPU type, whose
 * versionCode is the ABI offset + the main code (1xxx armv7, 2xxx arm64), the
 * way Flutter's `--split-per-abi` numbers them.
 */
async function build(
  versionName: string,
  versionCode: number,
  fields: Partial<{ status: string; isMandatory: boolean; splits: boolean; withFile: boolean }> = {}
) {
  const main =
    fields.withFile === false
      ? { fileName: `${TEST_PREFIX}-missing-${uniq()}.apk`, fileSize: 100 }
      : await apk('main', 100)
  let abiFiles: string | null = null
  if (fields.splits) {
    abiFiles = JSON.stringify({
      'arm64-v8a': { ...(await apk('arm64', 40)), versionCode: 2000 + versionCode },
      'armeabi-v7a': { ...(await apk('v7', 30)), versionCode: 1000 + versionCode },
    })
  }
  return AppVersion.create({
    versionName,
    versionCode,
    packageName: 'com.example.test',
    ...main,
    abiFiles,
    releaseNotes: `Notes for ${versionName}`,
    status: fields.status ?? 'published',
    isMandatory: fields.isMandatory ?? false,
  })
}

async function check(client: any, qs: Record<string, unknown>) {
  const response = await client.get('/api/app/version').qs({ platform: 'android', ...qs })
  response.assertStatus(200)
  return response.body().data
}

/** This table belongs to this file only; every test starts from no builds. */
const noBuilds = async () => {
  await AppVersion.query().delete()
}

test.group('App versions / update check', (group) => {
  group.each.setup(noBuilds)
  group.teardown(noBuilds)

  test('public: no sign-in needed, and with nothing published there is no update', async ({ client, assert }) => {
    assert.deepEqual(await check(client, { versionName: '1.0.0', versionCode: 1 }), {
      updateAvailable: false,
      forced: false,
      latest: null,
      // Off until the admin turns it on (Settings → Moby on the phone).
      features: { onDeviceAi: false, theme: null },
    })
    const { saveSetting } = await import('#services/app_settings')
    await saveSetting('assistant', 'on_device', 'true')
    try {
      const on = await check(client, { versionName: '1.0.0', versionCode: 1 })
      assert.deepEqual(on.features, { onDeviceAi: true, theme: null })
    } finally {
      await saveSetting('assistant', 'on_device', null)
    }
  })

  test('an older client is offered the newest published build', async ({ client, assert }) => {
    await build('1.0.4', 4)
    const latest = await build('1.0.5', 5)
    await build('1.0.6', 6, { status: 'blocked' })
    const data = await check(client, { versionName: '1.0.4', versionCode: 4 })
    assert.isTrue(data.updateAvailable)
    assert.isFalse(data.forced)
    assert.deepEqual(data.latest, {
      versionName: '1.0.5',
      versionCode: 5,
      releaseNotes: 'Notes for 1.0.5',
      fileSize: 100,
      abi: null,
      downloadPath: `/api/app/download/${latest.id}`,
      downloadUrl: `${process.env.APP_URL}/api/app/download/${latest.id}`,
    })
  })

  test('abis= picks the split APK of the first CPU type the device lists', async ({ client, assert }) => {
    const latest = await build('1.0.5', 5, { splits: true })
    const arm64 = await check(client, { versionName: '1.0.4', versionCode: 4, abis: 'arm64-v8a,armeabi-v7a,armeabi' })
    assert.include(arm64.latest, {
      abi: 'arm64-v8a',
      fileSize: 40,
      downloadPath: `/api/app/download/${latest.id}?abi=arm64-v8a`,
      // The version itself is always reported by its main code.
      versionCode: 5,
    })
    const v7 = await check(client, { versionName: '1.0.4', versionCode: 4, abis: ' armeabi-v7a , arm64-v8a ' })
    assert.include(v7.latest, { abi: 'armeabi-v7a', fileSize: 30 })
    // An ABI we have no split for falls through to the next one.
    const mixed = await check(client, { versionName: '1.0.4', versionCode: 4, abis: 'x86_64,armeabi-v7a' })
    assert.equal(mixed.latest.abi, 'armeabi-v7a')
  })

  test('no abis, or only unknown ones: the main file', async ({ client, assert }) => {
    const latest = await build('1.0.5', 5, { splits: true })
    for (const abis of [undefined, '', 'x86_64', 'x86,mips']) {
      const data = await check(client, { versionName: '1.0.4', versionCode: 4, abis })
      assert.include(
        data.latest,
        { abi: null, fileSize: 100, downloadPath: `/api/app/download/${latest.id}` },
        String(abis)
      )
    }
  })

  test('already on the newest version, with any of its split build codes: no update', async ({ client, assert }) => {
    await build('1.0.5', 5, { splits: true })
    for (const versionCode of [5, 1005, 2005]) {
      // An armv7 phone (1005) asking with arm64 listed first must not be offered 2005 forever.
      const data = await check(client, { versionName: '1.0.5', versionCode, abis: 'arm64-v8a,armeabi-v7a' })
      assert.isFalse(data.updateAvailable, String(versionCode))
      assert.isFalse(data.forced)
      assert.equal(data.latest.versionName, '1.0.5')
    }
  })

  test('the version name decides, not the build code', async ({ client, assert }) => {
    await build('1.0.5', 5, { splits: true })
    // An older version whose split code is larger than every code of the newest one.
    const older = await check(client, { versionName: '1.0.4', versionCode: 4004, abis: 'arm64-v8a' })
    assert.isTrue(older.updateAvailable)
    // A client newer than anything published is left alone.
    const newer = await check(client, { versionName: '1.0.6', versionCode: 1 })
    assert.isFalse(newer.updateAvailable)
    // "1.0.10" is newer than "1.0.9".
    await build('1.0.10', 10)
    const data = await check(client, { versionName: '1.0.9', versionCode: 9 })
    assert.isTrue(data.updateAvailable)
    assert.equal(data.latest.versionName, '1.0.10')
  })

  test('a mandatory newest build forces the update', async ({ client, assert }) => {
    await build('1.0.5', 5, { isMandatory: true })
    const old = await check(client, { versionName: '1.0.4', versionCode: 4 })
    assert.isTrue(old.updateAvailable)
    assert.isTrue(old.forced)
    // ...but not for a client that already has it.
    const current = await check(client, { versionName: '1.0.5', versionCode: 5 })
    assert.isFalse(current.updateAvailable)
    assert.isFalse(current.forced)
  })

  test('a blocked build forces its users to update, by main or split code', async ({ client, assert }) => {
    await build('1.0.3', 3)
    await build('1.0.4', 4, { status: 'blocked', splits: true })
    await build('1.0.5', 5)
    for (const versionCode of [4, 1004, 2004]) {
      const data = await check(client, { versionName: '1.0.4', versionCode })
      assert.isTrue(data.updateAvailable, String(versionCode))
      assert.isTrue(data.forced, String(versionCode))
      assert.equal(data.latest.versionName, '1.0.5')
    }
    // A build that is not blocked is only offered the update.
    const fine = await check(client, { versionName: '1.0.3', versionCode: 3 })
    assert.isTrue(fine.updateAvailable)
    assert.isFalse(fine.forced)
  })

  test('the old parameter names still work', async ({ client, assert }) => {
    await build('1.0.5', 5)
    const data = await check(client, { version_name: '1.0.5', version_code: 5 })
    assert.isFalse(data.updateAvailable)
  })
})

test.group('App versions / download', (group) => {
  group.each.setup(noBuilds)
  group.teardown(noBuilds)

  /** GET that keeps the raw bytes (the HTTP client does not buffer an APK by itself). */
  async function download(client: any, url: string, range?: string) {
    const request = client.get(url)
    if (range) request.header('range', range)
    request.request.buffer(true).parse((res: any, done: any) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => done(null, Buffer.concat(chunks)))
    })
    const response = await request
    return { response, bytes: response.response.body as Buffer }
  }

  test('the main file: whole, with its size, name and range support announced', async ({ client, assert }) => {
    const version = await build('1.0.5', 5, { splits: true })
    const { response, bytes } = await download(client, `/api/app/download/${version.id}`)
    response.assertStatus(200)
    assert.equal(response.header('content-type'), 'application/vnd.android.package-archive')
    assert.equal(response.header('content-length'), '100')
    assert.equal(response.header('accept-ranges'), 'bytes')
    assert.equal(response.header('content-disposition'), `attachment; filename="${version.fileName}"`)
    assert.lengthOf(bytes, 100)
    assert.isTrue(bytes.every((b) => b === 'm'.charCodeAt(0)))
  })

  test("?abi= serves that CPU type's split; an unknown abi serves the main file", async ({ client, assert }) => {
    const version = await build('1.0.5', 5, { splits: true })
    const arm64 = await download(client, `/api/app/download/${version.id}?abi=arm64-v8a`)
    arm64.response.assertStatus(200)
    assert.equal(arm64.response.header('content-length'), '40')
    assert.equal(
      arm64.response.header('content-disposition'),
      `attachment; filename="${version.abiMap['arm64-v8a'].fileName}"`
    )
    assert.isTrue(arm64.bytes.every((b) => b === 'a'.charCodeAt(0)))

    const v7 = await download(client, `/api/app/download/${version.id}?abi=armeabi-v7a`)
    assert.equal(v7.response.header('content-length'), '30')

    for (const abi of ['x86_64', '..%2F..%2F.env', '__proto__']) {
      const other = await download(client, `/api/app/download/${version.id}?abi=${abi}`)
      other.response.assertStatus(200)
      assert.equal(other.response.header('content-length'), '100', abi)
      assert.equal(other.response.header('content-disposition'), `attachment; filename="${version.fileName}"`, abi)
    }
  })

  test('a Range request gets 206 with just that part', async ({ client, assert }) => {
    const version = await build('1.0.5', 5, { splits: true })
    const part = await download(client, `/api/app/download/${version.id}`, 'bytes=10-19')
    part.response.assertStatus(206)
    assert.equal(part.response.header('content-range'), 'bytes 10-19/100')
    assert.equal(part.response.header('content-length'), '10')
    assert.lengthOf(part.bytes, 10)

    // Resuming a download: from an offset to the end, also on a split.
    const rest = await download(client, `/api/app/download/${version.id}?abi=arm64-v8a`, 'bytes=25-')
    rest.response.assertStatus(206)
    assert.equal(rest.response.header('content-range'), 'bytes 25-39/40')
    assert.lengthOf(rest.bytes, 15)

    // An end past the file is cut to the file.
    const long = await download(client, `/api/app/download/${version.id}`, 'bytes=90-5000')
    long.response.assertStatus(206)
    assert.equal(long.response.header('content-range'), 'bytes 90-99/100')
  })

  test('a range that starts after the end is 416', async ({ client, assert }) => {
    const version = await build('1.0.5', 5)
    const response = await client.get(`/api/app/download/${version.id}`).header('range', 'bytes=100-200')
    response.assertStatus(416)
    assert.equal(response.header('content-range'), 'bytes */100')
  })

  test('a blocked build, an unknown id and a missing file are 404', async ({ client }) => {
    const blocked = await build('1.0.4', 4, { status: 'blocked', splits: true })
    const a = await client.get(`/api/app/download/${blocked.id}`)
    a.assertStatus(404)
    a.assertBodyContains({ success: false, message: 'version_not_found' })
    ;(await client.get(`/api/app/download/${blocked.id}?abi=arm64-v8a`)).assertStatus(404)
    ;(await client.get('/api/app/download/99999999')).assertStatus(404)

    const lost = await build('1.0.5', 5, { withFile: false })
    const b = await client.get(`/api/app/download/${lost.id}`)
    b.assertStatus(404)
    b.assertBodyContains({ message: 'file_missing' })
  })
})
