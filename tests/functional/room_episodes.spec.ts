import { test } from '@japa/runner'
import { existsSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import type { ApiClient } from '@japa/api-client'
import Room from '#models/room'
import RoomEpisode from '#models/room_episode'
import { createEmptyRoom, createUploadRoom, makeMember, makeOwner, tinyVideo } from '#tests/helpers'

const videoPath = (name: string) => app.makePath('storage/videos', name)

/** Uploads one more episode to the room and returns its JSON. */
async function addEpisode(client: ApiClient, token: string, slug: string, title?: string): Promise<any> {
  const request = client.post(`/api/rooms/${slug}/episodes`).bearerToken(token)
  if (title !== undefined) request.field('title', title)
  const response = await request.file('video', await tinyVideo())
  response.assertStatus(200)
  return response.body().data.episode
}

async function listEpisodes(client: ApiClient, token: string, slug: string) {
  const response = await client.get(`/api/rooms/${slug}/episodes`).bearerToken(token)
  response.assertStatus(200)
  return response.body().data as { currentEpisodeId: number | null; items: any[] }
}

/** An upload room that already is a series: its own video (#1) plus "Second" and "Third". */
async function seriesRoom(client: ApiClient) {
  const owner = await makeOwner()
  const room = await createUploadRoom(client, owner.token, owner.group.id)
  const second = await addEpisode(client, owner.token, room.slug, 'Second')
  const third = await addEpisode(client, owner.token, room.slug, 'Third')
  const { items } = await listEpisodes(client, owner.token, room.slug)
  return { owner, room, first: items[0], second, third }
}

test.group('Room episodes / list and add', () => {
  test("needs sign-in and membership of the room's group", async ({ client }) => {
    const owner = await makeOwner()
    const stranger = await makeOwner()
    const room = await createEmptyRoom(client, owner.token, owner.group.id)
    ;(await client.get(`/api/rooms/${room.slug}/episodes`)).assertStatus(401)
    const hidden = await client.get(`/api/rooms/${room.slug}/episodes`).bearerToken(stranger.token)
    hidden.assertStatus(404)
    hidden.assertBodyContains({ message: 'room_not_found' })
    ;(await client.post(`/api/rooms/${room.slug}/episodes`).bearerToken(stranger.token)).assertStatus(404)
  })

  test('a plain room has no episodes', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    assert.deepEqual(await listEpisodes(client, owner.token, room.slug), { currentEpisodeId: null, items: [] })
  })

  test('adding the first episode turns the room into a series: its own video becomes #1 and stays current', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    const added = await addEpisode(client, owner.token, room.slug, '  S1E2   The  Sequel ')
    assert.include(added, { position: 2, title: 'S1E2 The Sequel', isCurrent: false, lastPosition: null })

    const { currentEpisodeId, items } = await listEpisodes(client, owner.token, room.slug)
    assert.lengthOf(items, 2)
    assert.deepEqual(items.map((e) => e.position), [1, 2])
    assert.equal(items[0].id, currentEpisodeId)
    assert.isTrue(items[0].isCurrent)
    assert.equal(items[1].id, added.id)

    // #1 keeps the room's own file; #2 has its own file on disk.
    const rows = await RoomEpisode.query().where('room_id', room.id).orderBy('position', 'asc')
    assert.equal(rows[0].videoFilename, room.videoFilename)
    assert.match(rows[1].videoFilename!, new RegExp(`^${room.slug}-ep-[0-9a-f-]+\\.mp4$`))
    assert.isTrue(existsSync(videoPath(rows[1].videoFilename!)))
    // The room still plays its first video.
    assert.equal((await Room.findOrFail(room.id)).videoFilename, room.videoFilename)
  })

  test('an episode added without a title is named after its position', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    await addEpisode(client, owner.token, room.slug, 'Second')
    const third = await addEpisode(client, owner.token, room.slug)
    assert.include(third, { position: 3, title: 'Episode 3' })
  })

  test('refused: a room type without episodes, no video at all, a YouTube link', async ({ client, assert }) => {
    const owner = await makeOwner()
    const empty = await createEmptyRoom(client, owner.token, owner.group.id)
    const unsupported = await client
      .post(`/api/rooms/${empty.slug}/episodes`)
      .bearerToken(owner.token)
      .file('video', await tinyVideo())
    unsupported.assertStatus(422)
    unsupported.assertBodyContains({ success: false, message: 'episodes_not_supported' })

    const room = await createUploadRoom(client, owner.token, owner.group.id)
    const nothing = await client.post(`/api/rooms/${room.slug}/episodes`).bearerToken(owner.token).json({ title: 'x' })
    nothing.assertStatus(422)
    const youtube = await client
      .post(`/api/rooms/${room.slug}/episodes`)
      .bearerToken(owner.token)
      .json({ videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
    youtube.assertStatus(422)
    youtube.assertBodyContains({ message: 'episode_link_unsupported' })
    assert.lengthOf((await listEpisodes(client, owner.token, room.slug)).items, 0)
  })
})

test.group('Room episodes / rename, reorder, switch, delete', () => {
  test('rename', async ({ client, assert }) => {
    const { owner, room, second } = await seriesRoom(client)
    const response = await client
      .patch(`/api/rooms/${room.slug}/episodes/${second.id}`)
      .bearerToken(owner.token)
      .json({ title: "S1E2 (Cat's in the Bag)" })
    response.assertStatus(200)
    const item = response.body().data.items.find((e: any) => e.id === second.id)
    assert.equal(item.title, "S1E2 (Cat's in the Bag)")

    const blank = await client
      .patch(`/api/rooms/${room.slug}/episodes/${second.id}`)
      .bearerToken(owner.token)
      .json({ title: '   ' })
    blank.assertStatus(422)
    blank.assertBodyContains({ message: 'title_required' })
    assert.equal((await RoomEpisode.findOrFail(second.id)).title, "S1E2 (Cat's in the Bag)")
  })

  test('an episode of another room, or one that does not exist, is 404', async ({ client }) => {
    const a = await seriesRoom(client)
    const b = await seriesRoom(client)
    const foreign = await client
      .patch(`/api/rooms/${a.room.slug}/episodes/${b.second.id}`)
      .bearerToken(a.owner.token)
      .json({ title: 'hijacked' })
    foreign.assertStatus(404)
    foreign.assertBodyContains({ message: 'episode_not_found' })
    ;(await client.post(`/api/rooms/${a.room.slug}/episodes/${b.second.id}/play`).bearerToken(a.owner.token)).assertStatus(404)
    ;(await client.delete(`/api/rooms/${a.room.slug}/episodes/999999`).bearerToken(a.owner.token)).assertStatus(404)
  })

  test('reorder: an episode moves to the wanted place and the rest close up', async ({ client, assert }) => {
    const { owner, room, first, second, third } = await seriesRoom(client)
    const move = (id: number, position: unknown) =>
      client.patch(`/api/rooms/${room.slug}/episodes/${id}`).bearerToken(owner.token).json({ position })

    const toFront = await move(third.id, 1)
    toFront.assertStatus(200)
    assert.deepEqual(toFront.body().data.items.map((e: any) => [e.id, e.position]), [
      [third.id, 1],
      [first.id, 2],
      [second.id, 3],
    ])
    // Out-of-range positions are clamped to the list.
    const toEnd = await move(third.id, 99)
    assert.deepEqual(toEnd.body().data.items.map((e: any) => e.id), [first.id, second.id, third.id])
    const below = await move(second.id, -5)
    assert.deepEqual(below.body().data.items.map((e: any) => e.id), [second.id, first.id, third.id])
    assert.deepEqual(below.body().data.items.map((e: any) => e.position), [1, 2, 3])

    const bad = await move(second.id, 'first')
    bad.assertStatus(422)
    bad.assertBodyContains({ message: 'invalid_position' })
    // Reordering never changes which episode is playing.
    assert.equal(below.body().data.currentEpisodeId, first.id)
  })

  test('switch: the room plays the chosen episode', async ({ client, assert }) => {
    const { owner, room, first, second } = await seriesRoom(client)
    const response = await client.post(`/api/rooms/${room.slug}/episodes/${second.id}/play`).bearerToken(owner.token)
    response.assertStatus(200)
    const data = response.body().data
    assert.equal(data.currentEpisodeId, second.id)
    assert.deepEqual(data.items.filter((e: any) => e.isCurrent).map((e: any) => e.id), [second.id])

    const row = await Room.findOrFail(room.id)
    const episode = await RoomEpisode.findOrFail(second.id)
    assert.equal(row.currentEpisodeId, second.id)
    assert.equal(row.videoFilename, episode.videoFilename)
    assert.notEqual(row.videoFilename, room.videoFilename)

    // Switching to the episode already playing changes nothing.
    const again = await client.post(`/api/rooms/${room.slug}/episodes/${second.id}/play`).bearerToken(owner.token)
    again.assertStatus(200)
    assert.equal(again.body().data.currentEpisodeId, second.id)
    // And back.
    const back = await client.post(`/api/rooms/${room.slug}/episodes/${first.id}/play`).bearerToken(owner.token)
    assert.equal(back.body().data.currentEpisodeId, first.id)
    assert.equal((await Room.findOrFail(room.id)).videoFilename, room.videoFilename)
  })

  test('delete: the playing episode is protected; another one goes with its file and the rest renumber', async ({ client, assert }) => {
    const { owner, room, first, second, third } = await seriesRoom(client)
    const current = await client.delete(`/api/rooms/${room.slug}/episodes/${first.id}`).bearerToken(owner.token)
    current.assertStatus(409)
    current.assertBodyContains({ success: false, message: 'episode_is_current' })

    const file = (await RoomEpisode.findOrFail(second.id)).videoFilename!
    assert.isTrue(existsSync(videoPath(file)))
    const response = await client.delete(`/api/rooms/${room.slug}/episodes/${second.id}`).bearerToken(owner.token)
    response.assertStatus(200)
    assert.deepEqual(response.body().data.items.map((e: any) => [e.id, e.position]), [
      [first.id, 1],
      [third.id, 2],
    ])
    assert.isFalse(existsSync(videoPath(file)))
    assert.isNull(await RoomEpisode.find(second.id))
    // The room's own video is untouched.
    assert.isTrue(existsSync(videoPath(room.videoFilename)))
  })

  test('deleting the room deletes every episode and file', async ({ client, assert }) => {
    const { owner, room } = await seriesRoom(client)
    const files = (await RoomEpisode.query().where('room_id', room.id)).map((e) => e.videoFilename!)
    assert.lengthOf(files, 3)
    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(owner.token)).assertStatus(200)
    for (const file of files) assert.isFalse(existsSync(videoPath(file)), file)
    assert.lengthOf(await RoomEpisode.query().where('room_id', room.id), 0)
  })

  test('delete video: a single-video room becomes an empty room', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    const response = await client.delete(`/api/rooms/${room.slug}/video`).bearerToken(owner.token)
    response.assertStatus(200)
    assert.deepEqual(response.body().data, { roomType: 'empty', currentEpisodeId: null, items: [] })
    assert.isFalse(existsSync(videoPath(room.videoFilename)))
    const row = await Room.findOrFail(room.id)
    assert.equal(row.roomType, 'empty')
    assert.equal(row.videoFilename, '')

    const again = await client.delete(`/api/rooms/${room.slug}/video`).bearerToken(owner.token)
    again.assertStatus(409)
    again.assertBodyContains({ message: 'room_has_no_video' })
  })
})

test.group('Room episodes / what a member who is not the host may do', () => {
  test('by default: see the list and switch episodes, but not add, rename, reorder or delete', async ({ client, assert }) => {
    const { owner, room, second, third } = await seriesRoom(client)
    const member = await makeMember(owner.group)
    const base = `/api/rooms/${room.slug}`

    assert.lengthOf((await listEpisodes(client, member.token, room.slug)).items, 3)

    const refused = [
      client.post(`${base}/episodes`).file('video', await tinyVideo()),
      client.patch(`${base}/episodes/${second.id}`).json({ title: 'mine' }),
      client.patch(`${base}/episodes/${second.id}`).json({ position: 1 }),
      client.delete(`${base}/episodes/${third.id}`),
      client.delete(`${base}/video`),
    ]
    for (const call of refused) {
      const response = await call.bearerToken(member.token)
      response.assertStatus(403)
      response.assertBodyContains({ success: false, message: 'no_permission' })
    }
    const after = await listEpisodes(client, owner.token, room.slug)
    assert.deepEqual(after.items.map((e) => e.title).slice(1), ['Second', 'Third'])

    const play = await client.post(`${base}/episodes/${second.id}/play`).bearerToken(member.token)
    play.assertStatus(200)
    assert.equal(play.body().data.currentEpisodeId, second.id)
  })

  test('host-only room: a member cannot switch episodes, the host can', async ({ client, assert }) => {
    const { owner, room, second } = await seriesRoom(client)
    const member = await makeMember(owner.group)
    const locked = await client
      .put(`/api/rooms/${room.slug}/permissions`)
      .bearerToken(owner.token)
      .json({ all: { control: false } })
    locked.assertStatus(200)

    const refused = await client.post(`/api/rooms/${room.slug}/episodes/${second.id}/play`).bearerToken(member.token)
    refused.assertStatus(403)
    refused.assertBodyContains({ message: 'host_only' })
    assert.notEqual((await Room.findOrFail(room.id)).currentEpisodeId, second.id)
    ;(await client.post(`/api/rooms/${room.slug}/episodes/${second.id}/play`).bearerToken(owner.token)).assertStatus(200)
  })

  test('a member given "add" and "edit" by the host may add, rename and delete', async ({ client, assert }) => {
    const { owner, room, second, third } = await seriesRoom(client)
    const member = await makeMember(owner.group)
    const granted = await client
      .put(`/api/rooms/${room.slug}/permissions`)
      .bearerToken(owner.token)
      .json({ users: { [member.user.id]: { add: true, edit: true } } })
    granted.assertStatus(200)

    const added = await addEpisode(client, member.token, room.slug, 'Fourth')
    assert.equal(added.position, 4)
    ;(await client.patch(`/api/rooms/${room.slug}/episodes/${second.id}`).bearerToken(member.token).json({ title: 'Renamed' })).assertStatus(200)
    ;(await client.delete(`/api/rooms/${room.slug}/episodes/${third.id}`).bearerToken(member.token)).assertStatus(200)
    const { items } = await listEpisodes(client, owner.token, room.slug)
    assert.deepEqual(items.map((e) => e.title).slice(1), ['Renamed', 'Fourth'])
  })

  test('only the host may change the privileges', async ({ client }) => {
    const { owner, room } = await seriesRoom(client)
    const member = await makeMember(owner.group)
    const response = await client
      .put(`/api/rooms/${room.slug}/permissions`)
      .bearerToken(member.token)
      .json({ all: { add: true, edit: true, delete: true } })
    response.assertStatus(403)
    response.assertBodyContains({ message: 'not_room_manager' })
  })
})

test.group('Room episodes / no duplicates, old videos removed', () => {
  test('the episode number is read from a title', async ({ assert }) => {
    const { episodeKey } = await import('#controllers/api/room_episodes_api_controller')
    assert.equal(episodeKey('S1E2 (Cat\'s in the Bag...)'), '1:2')
    assert.equal(episodeKey('Breaking Bad — S01E02'), '1:2')
    assert.equal(episodeKey('Show S1-E12'), '1:12')
    assert.equal(episodeKey('E3 (Name)'), '0:3')
    assert.isNull(episodeKey('Second'))
    assert.isNull(episodeKey('Movies 2024'))
    assert.isNull(episodeKey(''))
  })

  test('a link for an episode the room already has is refused', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    await addEpisode(client, owner.token, room.slug, 'S1E2 (Second)')
    const again = await client
      .post(`/api/rooms/${room.slug}/episodes`)
      .bearerToken(owner.token)
      .json({ title: 'S01E02', videoUrl: 'https://media.example.invalid/s1e2.mp4' })
    again.assertStatus(409)
    again.assertBodyContains({ success: false, message: 'episode_exists' })
    assert.lengthOf((await listEpisodes(client, owner.token, room.slug)).items, 2)
  })

  test('two phones asking for the next episode together: only the first download starts', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    await addEpisode(client, owner.token, room.slug, 'S1E2')
    const ask = () =>
      client
        .post(`/api/rooms/${room.slug}/episodes`)
        .bearerToken(owner.token)
        .json({ title: 'S1E3', videoUrl: 'https://media.example.invalid/s1e3.mp4' })
    const [a, b] = await Promise.all([ask(), ask()])
    const statuses = [a.status(), b.status()].sort()
    assert.deepEqual(statuses, [200, 409])
    const refused = a.status() === 409 ? a : b
    refused.assertBodyContains({ success: false, message: 'episode_adding' })
    assert.isString((a.status() === 200 ? a : b).body().data.jobId)
  })

  test('more than 5 videos: the oldest ones before the playing one are deleted with their files', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createUploadRoom(client, owner.token, owner.group.id)
    const added = []
    for (const n of [2, 3, 4, 5, 6]) added.push(await addEpisode(client, owner.token, room.slug, `S1E${n}`))
    // Six videos, but the room still plays the first: nothing is before it, so nothing goes.
    let list = await listEpisodes(client, owner.token, room.slug)
    assert.lengthOf(list.items, 6)

    // The room moves on to S1E5, then a seventh video arrives.
    const fifth = added[3]
    ;(await client.post(`/api/rooms/${room.slug}/episodes/${fifth.id}/play`).bearerToken(owner.token)).assertStatus(200)
    const secondFile = (await RoomEpisode.findOrFail(added[0].id)).videoFilename!
    assert.isTrue(existsSync(videoPath(secondFile)))
    await addEpisode(client, owner.token, room.slug, 'S1E7')

    list = await listEpisodes(client, owner.token, room.slug)
    assert.deepEqual(list.items.map((e) => e.title), ['S1E3', 'S1E4', 'S1E5', 'S1E6', 'S1E7'])
    assert.deepEqual(list.items.map((e) => e.position), [1, 2, 3, 4, 5])
    assert.equal(list.currentEpisodeId, fifth.id)
    // The two oldest are gone with their files (the room's first video and S1E2).
    assert.isFalse(existsSync(videoPath(secondFile)))
    assert.isNull(await RoomEpisode.find(added[0].id))
  })

  test('the limit comes from the settings; 0 keeps everything', async ({ client, assert }) => {
    const { saveSetting } = await import('#services/app_settings')
    await saveSetting('uploads', 'keep_videos', '0')
    try {
      const owner = await makeOwner()
      const room = await createUploadRoom(client, owner.token, owner.group.id)
      const added = []
      for (const n of [2, 3, 4, 5, 6]) added.push(await addEpisode(client, owner.token, room.slug, `S1E${n}`))
      ;(await client.post(`/api/rooms/${room.slug}/episodes/${added[4].id}/play`).bearerToken(owner.token)).assertStatus(200)
      await addEpisode(client, owner.token, room.slug, 'S1E7')
      assert.lengthOf((await listEpisodes(client, owner.token, room.slug)).items, 7)
    } finally {
      await saveSetting('uploads', 'keep_videos', null)
    }
  })
})
