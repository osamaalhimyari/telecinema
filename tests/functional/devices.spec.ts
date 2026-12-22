import { test } from '@japa/runner'
import Device from '#models/device'
import { saveSetting } from '#services/app_settings'
import { deviceCode, forgetDevices } from '#services/device_gate'
import { makeUser, uniq } from '#tests/helpers'

/** Settings → Devices, as the admin panel saves it. */
async function devices(enabled: boolean, pendingDefault = false) {
  await saveSetting('devices', 'enabled', enabled ? 'true' : null)
  await saveSetting('devices', 'pending_default', pendingDefault ? 'true' : null)
  forgetDevices()
}

/** The admin's decision on a device (Admin → Devices). */
async function decide(key: string, status: 'approved' | 'blocked') {
  await Device.query().where('device_key', `app:${key}`).update({ status })
  forgetDevices()
}

const phone = () => `phone-${uniq()}`

test.group('Device approval', (group) => {
  // Off again after every test, so no other test file ever sees the feature on.
  group.each.teardown(() => devices(false))

  test('feature off: nothing is checked and no device is listed', async ({ client, assert }) => {
    const { token } = await makeUser()
    const key = phone()
    ;(await client.get('/api/auth/me').bearerToken(token).header('x-device-key', key)).assertStatus(200)
    assert.isNull(await Device.findBy('device_key', `app:${key}`))
    const state = await client.get('/api/device').header('x-device-key', key)
    state.assertStatus(200)
    assert.deepEqual(state.body().data, { enabled: false, state: 'approved', code: null })
  })

  test('on, "allow all": a new device gets in and is listed as new', async ({ client, assert }) => {
    await devices(true, false)
    const { user, token } = await makeUser()
    const key = phone()
    const response = await client
      .get('/api/auth/me')
      .bearerToken(token)
      .header('x-device-key', key)
      .header('x-device-name', 'Pixel 8')
    response.assertStatus(200)
    const row = await Device.findByOrFail('device_key', `app:${key}`)
    assert.equal(row.status, 'new')
    assert.equal(row.kind, 'app')
    assert.equal(row.name, 'Pixel 8')
    assert.equal(row.userId, user.id)
    assert.equal(row.code, deviceCode(`app:${key}`))
    const state = await client.get('/api/device').header('x-device-key', key)
    assert.deepEqual(state.body().data, { enabled: true, state: 'approved', code: row.code })
  })

  test('on, "new devices wait": a new device is stopped with 403 device_pending and its code', async ({ client, assert }) => {
    await devices(true, true)
    const { token } = await makeUser()
    const key = phone()
    const response = await client.get('/api/auth/me').bearerToken(token).header('x-device-key', key)
    response.assertStatus(403)
    assert.deepEqual(response.body(), {
      success: false,
      message: 'device_pending',
      data: { code: deviceCode(`app:${key}`) },
    })
    // The waiting screen can ask without being signed in.
    const state = await client.get('/api/device').header('x-device-key', key)
    state.assertStatus(200)
    assert.deepEqual(state.body().data, { enabled: true, state: 'pending', code: deviceCode(`app:${key}`) })
  })

  test('a pending device gets in once the admin approves it', async ({ client, assert }) => {
    await devices(true, true)
    const { token } = await makeUser()
    const key = phone()
    ;(await client.get('/api/groups').bearerToken(token).header('x-device-key', key)).assertStatus(403)
    await decide(key, 'approved')
    ;(await client.get('/api/groups').bearerToken(token).header('x-device-key', key)).assertStatus(200)
    const state = await client.get('/api/device').header('x-device-key', key)
    assert.equal(state.body().data.state, 'approved')
  })

  test('a blocked device is refused even under "allow all"', async ({ client, assert }) => {
    await devices(true, false)
    const { token } = await makeUser()
    const key = phone()
    ;(await client.get('/api/auth/me').bearerToken(token).header('x-device-key', key)).assertStatus(200)
    await decide(key, 'blocked')
    const response = await client.get('/api/auth/me').bearerToken(token).header('x-device-key', key)
    response.assertStatus(403)
    response.assertBodyContains({ message: 'device_blocked', data: { code: deviceCode(`app:${key}`) } })
    const state = await client.get('/api/device').header('x-device-key', key)
    assert.equal(state.body().data.state, 'blocked')
    // Another phone of the same account is not affected.
    ;(await client.get('/api/auth/me').bearerToken(token).header('x-device-key', phone())).assertStatus(200)
  })

  test('a request with no device id passes under "allow all" and waits under "new devices wait"', async ({ client, assert }) => {
    const { token } = await makeUser()
    await devices(true, false)
    ;(await client.get('/api/auth/me').bearerToken(token)).assertStatus(200)
    await devices(true, true)
    const response = await client.get('/api/auth/me').bearerToken(token)
    response.assertStatus(403)
    assert.deepEqual(response.body(), { success: false, message: 'device_pending', data: { code: null } })
    const state = await client.get('/api/device')
    assert.deepEqual(state.body().data, { enabled: true, state: 'pending', code: null })
  })

  test('the older x-device-id header identifies a phone, and its decision follows it to x-device-key', async ({ client, assert }) => {
    await devices(true, true)
    const { token } = await makeUser()
    const oldId = phone()
    ;(await client.get('/api/auth/me').bearerToken(token).header('x-device-id', oldId)).assertStatus(403)
    await decide(oldId, 'approved')
    ;(await client.get('/api/auth/me').bearerToken(token).header('x-device-id', oldId)).assertStatus(200)
    // After the app update the phone sends both ids: the approved row is kept.
    const newKey = phone()
    const updated = await client
      .get('/api/auth/me')
      .bearerToken(token)
      .header('x-device-id', oldId)
      .header('x-device-key', newKey)
    updated.assertStatus(200)
    assert.isNull(await Device.findBy('device_key', `app:${oldId}`))
    assert.equal((await Device.findByOrFail('device_key', `app:${newKey}`)).status, 'approved')
  })

  test('sign-in comes first: no token is 401, not a device answer', async ({ client }) => {
    await devices(true, true)
    const response = await client.get('/api/auth/me').header('x-device-key', phone())
    response.assertStatus(401)
  })
})
