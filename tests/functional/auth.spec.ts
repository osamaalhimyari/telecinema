import { test } from '@japa/runner'
import User from '#models/user'
import Group from '#models/group'
import GroupMember from '#models/group_member'
import { googleToken, makeUser, uniq } from '#tests/helpers'

test.group('Auth / Google sign-in', () => {
  test('first sign-in creates the user, a first group and a working token', async ({ client, assert }) => {
    const google = googleToken()
    const response = await client.post('/api/auth/google').json({ idToken: google.idToken })
    response.assertStatus(200)
    const { token, user } = response.body().data
    assert.isString(token)
    assert.equal(user.email, google.email)
    assert.equal(user.name, google.name)
    assert.notProperty(user, 'password')

    const row = await User.findByOrFail('google_sub', google.sub)
    assert.equal(row.id, user.id)
    const memberships = await GroupMember.query().where('user_id', row.id)
    assert.lengthOf(memberships, 1)
    assert.equal(memberships[0].role, 'owner')
    const group = await Group.findOrFail(memberships[0].groupId)
    assert.equal(group.ownerId, row.id)
    assert.equal(group.name, google.name)

    const me = await client.get('/api/auth/me').bearerToken(token)
    me.assertStatus(200)
    assert.equal(me.body().data.user.id, row.id)
  })

  test('signing in again is the same user and adds no second group', async ({ client, assert }) => {
    const google = googleToken()
    const first = await client.post('/api/auth/google').json({ idToken: google.idToken })
    const second = await client.post('/api/auth/google').json({ idToken: google.idToken })
    second.assertStatus(200)
    assert.equal(second.body().data.user.id, first.body().data.user.id)
    assert.notEqual(second.body().data.token, first.body().data.token)
    const memberships = await GroupMember.query().where('user_id', first.body().data.user.id)
    assert.lengthOf(memberships, 1)
  })

  test('an old account with the same email (other capitals) is linked, not duplicated', async ({ client, assert }) => {
    const id = uniq()
    const old = await User.create({ email: `Old.${id}@Test.Local`, password: 'whatever-pw', fullName: null })
    const google = googleToken({ email: `old.${id}@test.local` })
    const response = await client.post('/api/auth/google').json({ idToken: google.idToken })
    response.assertStatus(200)
    assert.equal(response.body().data.user.id, old.id)
    await old.refresh()
    assert.equal(old.googleSub, google.sub)
  })

  test('a token Google does not accept is refused with 401', async ({ client }) => {
    const response = await client.post('/api/auth/google').json({ idToken: 'this-token-was-never-issued-by-google' })
    response.assertStatus(401)
    response.assertBodyContains({ success: false, message: 'google_token_invalid' })
  })

  test('an unverified email or a foreign issuer is refused with 401', async ({ client }) => {
    const unverified = googleToken({ email_verified: false })
    const a = await client.post('/api/auth/google').json({ idToken: unverified.idToken })
    a.assertStatus(401)
    const foreign = googleToken({ iss: 'https://evil.example' })
    const b = await client.post('/api/auth/google').json({ idToken: foreign.idToken })
    b.assertStatus(401)
    b.assertBodyContains({ message: 'google_token_invalid' })
  })

  test('a missing or too short idToken fails validation (422)', async ({ client }) => {
    const none = await client.post('/api/auth/google').json({})
    none.assertStatus(422)
    const short = await client.post('/api/auth/google').json({ idToken: 'short' })
    short.assertStatus(422)
  })

  test('with no client ID configured sign-in answers 503', async ({ client, cleanup }) => {
    const saved = process.env.GOOGLE_CLIENT_IDS
    delete process.env.GOOGLE_CLIENT_IDS
    cleanup(() => {
      process.env.GOOGLE_CLIENT_IDS = saved
    })
    const response = await client.post('/api/auth/google').json({ idToken: googleToken().idToken })
    response.assertStatus(503)
    response.assertBodyContains({ message: 'google_not_configured' })
  })

  test('a blocked user cannot sign in (403)', async ({ client, assert }) => {
    const google = googleToken()
    await client.post('/api/auth/google').json({ idToken: google.idToken })
    await User.query().where('google_sub', google.sub).update({ is_blocked: true })
    const response = await client.post('/api/auth/google').json({ idToken: google.idToken })
    response.assertStatus(403)
    response.assertBodyContains({ success: false, message: 'account_blocked' })
    assert.notProperty(response.body(), 'data')
  })

  test('a blocked user is refused on every call with a token they already hold', async ({ client }) => {
    const { user, token } = await makeUser()
    ;(await client.get('/api/auth/me').bearerToken(token)).assertStatus(200)
    user.isBlocked = true
    await user.save()
    const response = await client.get('/api/auth/me').bearerToken(token)
    response.assertStatus(403)
    response.assertBodyContains({ message: 'account_blocked' })
  })
})

test.group('Auth / me, preferences, logout', () => {
  test('me needs a bearer token', async ({ client }) => {
    const none = await client.get('/api/auth/me')
    none.assertStatus(401)
    none.assertBodyContains({ success: false, message: 'unauthenticated' })
    const garbage = await client.get('/api/auth/me').bearerToken('oat_not-a-real-token')
    garbage.assertStatus(401)
  })

  test('me returns the public user only', async ({ client, assert }) => {
    const { user, token } = await makeUser({ fullName: 'Sara Test' })
    const response = await client.get('/api/auth/me').bearerToken(token)
    response.assertStatus(200)
    assert.deepEqual(response.body().data.user, {
      id: user.id,
      name: 'Sara Test',
      email: user.email,
      avatarUrl: null,
      lang: null,
      theme: null,
    })
  })

  test('preferences saves a known language and theme and ignores anything else', async ({ client, assert }) => {
    const { token } = await makeUser()
    const ok = await client.patch('/api/auth/preferences').bearerToken(token).json({ lang: 'ar', theme: 'light' })
    ok.assertStatus(200)
    assert.equal(ok.body().data.user.lang, 'ar')
    assert.equal(ok.body().data.user.theme, 'light')
    const bad = await client.patch('/api/auth/preferences').bearerToken(token).json({ lang: 'fr', theme: 'pink' })
    bad.assertStatus(200)
    assert.equal(bad.body().data.user.lang, 'ar')
    assert.equal(bad.body().data.user.theme, 'light')
  })

  test('logout revokes the token that was used', async ({ client }) => {
    const { token } = await makeUser()
    const other = await makeUser()
    ;(await client.post('/api/auth/logout').bearerToken(token)).assertStatus(200)
    ;(await client.get('/api/auth/me').bearerToken(token)).assertStatus(401)
    // Somebody else's token is untouched.
    ;(await client.get('/api/auth/me').bearerToken(other.token)).assertStatus(200)
  })
})
