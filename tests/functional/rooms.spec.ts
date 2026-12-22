import { test } from '@japa/runner'
import { existsSync, statSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import Room from '#models/room'
import {
  createEmptyRoom,
  createUploadRoom,
  makeMember,
  makeOwner,
  makeUser,
  roomName,
  textFile,
  TEST_PREFIX,
} from '#tests/helpers'

const videoPath = (name: string) => app.makePath('storage/videos', name)

test.group('Rooms / create', () => {
  test('needs sign-in', async ({ client }) => {
    ;(await client.get('/api/rooms')).assertStatus(401)
    ;(await client.post('/api/rooms').json({ name: roomName(), roomType: 'empty' })).assertStatus(401)
    ;(await client.get('/api/rooms/anything')).assertStatus(401)
  })

  test('validation: name, room type and password length', async ({ client }) => {
    const owner = await makeOwner()
    const post = (body: Record<string, unknown>) =>
      client.post('/api/rooms').bearerToken(owner.token).json({ groupId: owner.group.id, ...body })
    ;(await post({ roomType: 'empty' })).assertStatus(422)
    ;(await post({ name: 'x', roomType: 'empty' })).assertStatus(422)
    ;(await post({ name: 'x'.repeat(300), roomType: 'empty' })).assertStatus(422)
    ;(await post({ name: roomName() })).assertStatus(422)
    ;(await post({ name: roomName(), roomType: 'hologram' })).assertStatus(422)
    ;(await post({ name: roomName(), roomType: 'empty', password: 'abc' })).assertStatus(422)
    ;(await post({ name: roomName(), roomType: 'empty', thumbnail: 'not a url' })).assertStatus(422)
  })

  test('a group is required, and it must be one of mine', async ({ client, assert }) => {
    const owner = await makeOwner()
    const other = await makeOwner()
    const name = roomName()
    const none = await client.post('/api/rooms').bearerToken(owner.token).json({ name, roomType: 'empty' })
    none.assertStatus(422)
    none.assertBodyContains({ success: false, message: 'group_required' })

    const foreign = await client
      .post('/api/rooms')
      .bearerToken(owner.token)
      .json({ name, roomType: 'empty', groupId: other.group.id })
    foreign.assertStatus(404)
    foreign.assertBodyContains({ message: 'group_not_found' })
    assert.isNull(await Room.findBy('name', name))
  })

  test('an empty room is created in my group with me as its creator', async ({ client, assert }) => {
    const owner = await makeOwner()
    const name = roomName()
    const response = await client
      .post('/api/rooms')
      .bearerToken(owner.token)
      .json({ groupId: owner.group.id, name, roomType: 'empty', category: 'movie', imdbId: 'tt0000001' })
    response.assertStatus(200)
    const room = response.body().data.room
    assert.include(room, {
      name,
      slug: name.replace(' ', '-'),
      roomType: 'empty',
      groupId: owner.group.id,
      createdBy: owner.user.id,
      hasPassword: false,
      viewerCount: 0,
      videoSize: null,
      category: 'movie',
      imdbId: 'tt0000001',
    })
    // Never sent to clients.
    assert.notProperty(room, 'passwordHash')
    assert.notProperty(room, 'memberPermissions')
    // A room with no poster gets a placeholder.
    assert.isNotEmpty(room.thumbnailFilename)
  })

  test('two rooms with the same name get different slugs', async ({ client, assert }) => {
    const owner = await makeOwner()
    const name = roomName()
    const a = await createEmptyRoom(client, owner.token, owner.group.id, { name })
    const b = await createEmptyRoom(client, owner.token, owner.group.id, { name })
    assert.notEqual(a.slug, b.slug)
    assert.isTrue(b.slug.startsWith(a.slug))
  })

  test('upload: a video file becomes an upload room, and deleting the room deletes the file', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    assert.equal(room.roomType, 'upload')
    assert.equal(room.videoFilename, `${room.slug}.mp4`)
    assert.isTrue(room.slug.startsWith(TEST_PREFIX))
    assert.isTrue(existsSync(videoPath(room.videoFilename)))
    assert.equal(room.videoSize, statSync(videoPath(room.videoFilename)).size)

    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(owner.token)).assertStatus(200)
    assert.isFalse(existsSync(videoPath(room.videoFilename)))
    assert.isNull(await Room.findBy('slug', room.slug))
  })

  test('upload: no file, or a file that is not a video, is refused and nothing is stored', async ({ client, assert }) => {
    const owner = await makeOwner()
    const name = roomName()
    const none = await client
      .post('/api/rooms')
      .bearerToken(owner.token)
      .json({ groupId: owner.group.id, name, roomType: 'upload' })
    none.assertStatus(422)

    const wrong = await client
      .post('/api/rooms')
      .bearerToken(owner.token)
      .field('groupId', String(owner.group.id))
      .field('name', name)
      .field('roomType', 'upload')
      .file('video', await textFile())
    wrong.assertStatus(422)
    assert.isNull(await Room.findBy('name', name))
    assert.isFalse(existsSync(videoPath(`${name.replace(' ', '-')}.txt`)))
  })
})

test.group('Rooms / list and show', () => {
  test('the list holds the rooms of my groups only, newest first', async ({ client, assert }) => {
    const owner = await makeOwner()
    const stranger = await makeOwner()
    const first = await createEmptyRoom(client, owner.token, owner.group.id)
    const second = await createEmptyRoom(client, owner.token, owner.group.id)
    const theirs = await createEmptyRoom(client, stranger.token, stranger.group.id)

    const mine = await client.get('/api/rooms').bearerToken(owner.token)
    mine.assertStatus(200)
    assert.deepEqual(mine.body().data.rooms.map((r: any) => r.slug), [second.slug, first.slug])

    const other = await client.get('/api/rooms').bearerToken(stranger.token)
    assert.deepEqual(other.body().data.rooms.map((r: any) => r.slug), [theirs.slug])
  })

  test('a member of the group sees its rooms; ?groupId narrows the list and never widens it', async ({ client, assert }) => {
    const owner = await makeOwner()
    const stranger = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(client, owner.token, owner.group.id)
    await createEmptyRoom(client, stranger.token, stranger.group.id)

    const asMember = await client.get('/api/rooms').bearerToken(member.token)
    assert.deepEqual(asMember.body().data.rooms.map((r: any) => r.slug), [room.slug])

    const narrowed = await client.get('/api/rooms').qs({ groupId: owner.group.id }).bearerToken(member.token)
    assert.deepEqual(narrowed.body().data.rooms.map((r: any) => r.slug), [room.slug])

    const foreign = await client.get('/api/rooms').qs({ groupId: stranger.group.id }).bearerToken(member.token)
    foreign.assertStatus(200)
    assert.deepEqual(foreign.body().data.rooms, [])
  })

  test('a user with no group gets an empty list', async ({ client, assert }) => {
    const owner = await makeOwner()
    await createEmptyRoom(client, owner.token, owner.group.id)
    const loner = await makeUser()
    const response = await client.get('/api/rooms').bearerToken(loner.token)
    response.assertStatus(200)
    assert.deepEqual(response.body().data.rooms, [])
  })

  test("show: a member gets the room, anyone else 404 (as if it didn't exist)", async ({ client, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const stranger = await makeOwner()
    const room = await createEmptyRoom(client, owner.token, owner.group.id)

    const ok = await client.get(`/api/rooms/${room.slug}`).bearerToken(member.token)
    ok.assertStatus(200)
    assert.equal(ok.body().data.room.id, room.id)

    const hidden = await client.get(`/api/rooms/${room.slug}`).bearerToken(stranger.token)
    hidden.assertStatus(404)
    hidden.assertBodyContains({ message: 'room_not_found' })
    const missing = await client.get('/api/rooms/zztest-no-such-room').bearerToken(owner.token)
    missing.assertStatus(404)
  })
})

test.group('Rooms / join (unlock)', () => {
  test('an open room needs no password', async ({ client }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(client, owner.token, owner.group.id)
    const response = await client.post(`/api/rooms/${room.slug}/unlock`).bearerToken(member.token)
    response.assertStatus(200)
    response.assertBodyContains({ success: true })
  })

  test('a protected room: wrong or missing password 403, the right one passes', async ({ client, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(client, owner.token, owner.group.id, { password: 'popcorn1' })
    assert.isTrue(room.hasPassword)
    const unlock = (body: Record<string, unknown>) =>
      client.post(`/api/rooms/${room.slug}/unlock`).bearerToken(member.token).json(body)

    const missing = await unlock({})
    missing.assertStatus(403)
    missing.assertBodyContains({ success: false, message: 'incorrect_password' })
    ;(await unlock({ password: 'popcorn2' })).assertStatus(403)
    ;(await unlock({ password: 'popcorn1' })).assertStatus(200)
  })

  test('the password does not open a room of a group I am not in', async ({ client }) => {
    const owner = await makeOwner()
    const stranger = await makeOwner()
    const room = await createEmptyRoom(client, owner.token, owner.group.id, { password: 'popcorn1' })
    const response = await client
      .post(`/api/rooms/${room.slug}/unlock`)
      .bearerToken(stranger.token)
      .json({ password: 'popcorn1' })
    response.assertStatus(404)
  })
})

test.group('Rooms / delete and move', () => {
  test('the creator deletes their room', async ({ client, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(client, member.token, owner.group.id)
    assert.equal(room.createdBy, member.user.id)
    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(member.token)).assertStatus(200)
    ;(await client.get(`/api/rooms/${room.slug}`).bearerToken(member.token)).assertStatus(404)
  })

  test("the group owner deletes a member's room", async ({ client }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(client, member.token, owner.group.id)
    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(owner.token)).assertStatus(200)
  })

  test('another member may not delete it, unless the creator gave them that privilege', async ({ client, assert }) => {
    const owner = await makeOwner()
    const creator = await makeMember(owner.group)
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(client, creator.token, owner.group.id)

    const refused = await client.delete(`/api/rooms/${room.slug}`).bearerToken(member.token)
    refused.assertStatus(403)
    refused.assertBodyContains({ success: false, message: 'no_permission' })
    assert.isNotNull(await Room.findBy('slug', room.slug))

    const granted = await client
      .put(`/api/rooms/${room.slug}/permissions`)
      .bearerToken(creator.token)
      .json({ users: { [member.user.id]: { delete: true } } })
    granted.assertStatus(200)
    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(member.token)).assertStatus(200)
  })

  test('someone outside the group gets 404 and the room stays', async ({ client, assert }) => {
    const owner = await makeOwner()
    const stranger = await makeOwner()
    const room = await createEmptyRoom(client, owner.token, owner.group.id)
    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(stranger.token)).assertStatus(404)
    assert.isNotNull(await Room.findBy('slug', room.slug))
  })

  test('a protected room is only deleted with its password', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createEmptyRoom(client, owner.token, owner.group.id, { password: 'popcorn1' })
    const wrong = await client.delete(`/api/rooms/${room.slug}`).bearerToken(owner.token).json({ password: 'nope1' })
    wrong.assertStatus(403)
    wrong.assertBodyContains({ message: 'incorrect_password' })
    assert.isNotNull(await Room.findBy('slug', room.slug))
    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(owner.token).json({ password: 'popcorn1' })).assertStatus(200)
  })

  test('move: the creator moves a room to another of their groups, never to a group they are not in', async ({ client, assert }) => {
    const owner = await makeOwner()
    const second = (await client.post('/api/groups').bearerToken(owner.token).json({ name: 'Second' })).body().data.group
    const stranger = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(client, owner.token, owner.group.id)

    const notManager = await client.patch(`/api/rooms/${room.slug}`).bearerToken(member.token).json({ groupId: owner.group.id })
    notManager.assertStatus(403)
    notManager.assertBodyContains({ message: 'not_room_manager' })

    const foreign = await client.patch(`/api/rooms/${room.slug}`).bearerToken(owner.token).json({ groupId: stranger.group.id })
    foreign.assertStatus(404)

    const moved = await client.patch(`/api/rooms/${room.slug}`).bearerToken(owner.token).json({ groupId: second.id })
    moved.assertStatus(200)
    assert.equal(moved.body().data.room.groupId, second.id)
    // The old group's member no longer sees it.
    ;(await client.get(`/api/rooms/${room.slug}`).bearerToken(member.token)).assertStatus(404)
  })
})
