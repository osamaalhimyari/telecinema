import { test } from '@japa/runner'
import { JWT } from 'google-auth-library'
import { saveSetting } from '#services/app_settings'
import { createEmptyRoom, makeMember, makeOwner, makeUser, uniq } from '#tests/helpers'

/*
|--------------------------------------------------------------------------
| "A new room" notification
|--------------------------------------------------------------------------
|
| Firebase is faked: the access token and the send request never leave this
| machine. Each test reads which device tokens a send was made for.
*/

const FCM = 'https://fcm.googleapis.com/'
let sentTo: string[] = []
const realFetch = globalThis.fetch
const realToken = JWT.prototype.getAccessToken

async function pushOn() {
  await saveSetting('notifications', 'enabled', 'true')
  await saveSetting(
    'notifications',
    'service_account',
    JSON.stringify({ project_id: 'zztest', client_email: 'zztest@test.local', private_key: 'not-a-real-key' })
  )
  JWT.prototype.getAccessToken = async () => ({ token: 'zztest-access-token' }) as any
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    if (!url.startsWith(FCM)) return realFetch(input, init)
    sentTo.push(JSON.parse(String(init?.body)).message.token)
    return new Response('{}', { status: 200 })
  }) as typeof fetch
}

async function pushOff() {
  globalThis.fetch = realFetch
  JWT.prototype.getAccessToken = realToken
  await saveSetting('notifications', 'service_account', null)
  await saveSetting('notifications', 'enabled', null)
}

/** Registers a device for [token]'s user and returns its Firebase token. */
async function device(client: any, token: string): Promise<string> {
  const fcm = `zztest-device-${uniq()}-${uniq()}`
  ;(await client.post('/api/push/register').bearerToken(token).json({ token: fcm, platform: 'android' })).assertStatus(200)
  return fcm
}

/** The afterCreate hook sends in the background: wait for it. */
async function settled(want: number) {
  for (let i = 0; i < 40 && sentTo.length < want; i++) await new Promise((r) => setTimeout(r, 50))
  await new Promise((r) => setTimeout(r, 150))
}

test.group('Push: a new room', (group) => {
  group.setup(pushOn)
  group.teardown(pushOff)
  group.each.setup(() => {
    sentTo = []
  })

  test('private group: the other members are told, not the creator', async ({ client, assert }) => {
    const owner = await makeOwner()
    const friend = await makeMember(owner.group)
    const ownerDevice = await device(client, owner.token)
    const friendDevice = await device(client, friend.token)

    await createEmptyRoom(client, owner.token, owner.group.id)
    await settled(1)
    assert.deepEqual(sentTo, [friendDevice])
    assert.notInclude(sentTo, ownerDevice)
  })

  test('public group: a member who joined from the public list is told too', async ({ client, assert }) => {
    const owner = await makeOwner()
    ;(await client.patch(`/api/groups/${owner.group.id}`).bearerToken(owner.token).json({ isPublic: true })).assertStatus(200)
    const joiner = await makeUser()
    ;(await client.post(`/api/groups/${owner.group.id}/join`).bearerToken(joiner.token)).assertStatus(200)
    const joinerDevice = await device(client, joiner.token)
    const ownerDevice = await device(client, owner.token)

    // The owner creates a room: the member hears of it.
    await createEmptyRoom(client, owner.token, owner.group.id)
    await settled(1)
    assert.deepEqual(sentTo, [joinerDevice])

    // A member who muted the group (the bell on the group page) is skipped.
    sentTo = []
    ;(await client.patch(`/api/groups/${owner.group.id}/mute`).bearerToken(joiner.token).json({ muted: true })).assertStatus(200)
    await createEmptyRoom(client, owner.token, owner.group.id)
    await settled(1)
    assert.deepEqual(sentTo, [])
    ;(await client.patch(`/api/groups/${owner.group.id}/mute`).bearerToken(joiner.token).json({ muted: false })).assertStatus(200)

    // The member creates a room: the owner hears of it.
    sentTo = []
    await createEmptyRoom(client, joiner.token, owner.group.id)
    await settled(1)
    assert.deepEqual(sentTo, [ownerDevice])
  })
})
