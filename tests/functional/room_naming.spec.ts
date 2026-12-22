import { test } from '@japa/runner'
import Room, { splitEpisodeFromName } from '#models/room'
import type { ApiClient } from '@japa/api-client'
import { makeOwner, tinyVideo } from '#tests/helpers'

async function createRoom(client: ApiClient, token: string, groupId: number, name: string, category: string) {
  const response = await client
    .post('/api/rooms')
    .bearerToken(token)
    .field('groupId', String(groupId))
    .field('name', name)
    .field('category', category)
    .field('roomType', 'upload')
    .file('video', await tinyVideo())
  response.assertStatus(200)
  return response.body().data.room
}

test.group('Room naming / show name and episode title', () => {
  test('only an episode ending is split off the name', ({ assert }) => {
    assert.deepEqual(splitEpisodeFromName('Breaking Bad — S1E1 (Pilot)'), { name: 'Breaking Bad', episodeTitle: 'S1E1 (Pilot)' })
    assert.deepEqual(splitEpisodeFromName('Breaking Bad — S01E02'), { name: 'Breaking Bad', episodeTitle: 'S01E02' })
    assert.deepEqual(splitEpisodeFromName('Show — E05'), { name: 'Show', episodeTitle: 'E05' })
    assert.isNull(splitEpisodeFromName('Dune — 1080p'))
    assert.isNull(splitEpisodeFromName('WALL-E'))
    assert.isNull(splitEpisodeFromName('Movie — Extended'))
  })

  test('a series room keeps the show as its name; its first video gets the episode title', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createRoom(client, owner.token, owner.group.id, 'Breaking Bad — S1E1 (Pilot)', 'series')
    assert.equal(room.name, 'Breaking Bad')
    assert.equal(room.episodeTitle, 'S1E1 (Pilot)')

    const add = await client
      .post(`/api/rooms/${room.slug}/episodes`)
      .bearerToken(owner.token)
      .field('title', "S1E2 (Cat's in the Bag...)")
      .file('video', await tinyVideo())
    add.assertStatus(200)
    const list = await client.get(`/api/rooms/${room.slug}/episodes`).bearerToken(owner.token)
    const titles = list.body().data.items.map((e: any) => e.title)
    assert.deepEqual(titles, ['S1E1 (Pilot)', "S1E2 (Cat's in the Bag...)"])
    assert.equal((await Room.findByOrFail('slug', room.slug)).name, 'Breaking Bad')
  })

  test('a movie room keeps its whole name', async ({ client, assert }) => {
    const owner = await makeOwner()
    const room = await createRoom(client, owner.token, owner.group.id, 'Show — E05', 'movies')
    assert.equal(room.name, 'Show — E05')
    assert.isNull(room.episodeTitle ?? null)
  })
})
