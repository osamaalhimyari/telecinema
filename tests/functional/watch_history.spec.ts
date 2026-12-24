import { test } from '@japa/runner'
import { io as connect, type Socket } from 'socket.io-client'
import db from '@adonisjs/lucid/services/db'
import type { ApiClient } from '@japa/api-client'
import { titleKey } from '#services/watch_history'
import { bootSockets, disconnectSockets, makeMember, makeOwner, tinyVideo, TEST_PREFIX, uniq } from '#tests/helpers'

function once<T = any>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${event}" within 5 s`)), 5000)
    socket.once(event, (payload: T) => {
      clearTimeout(timer)
      resolve(payload)
    })
  })
}

async function rowsOf(userId: number) {
  return db.from('watch_history').where('user_id', userId).orderBy('id')
}

/** The log is written just after the join is answered: wait for it. */
async function waitRows(userId: number, count: number) {
  for (let i = 0; i < 50; i++) {
    const rows = await rowsOf(userId)
    if (rows.length >= count) return rows
    await new Promise((r) => setTimeout(r, 40))
  }
  return rowsOf(userId)
}

async function createSeriesRoom(client: ApiClient, token: string, groupId: number, name: string) {
  const response = await client
    .post('/api/rooms')
    .bearerToken(token)
    .field('groupId', String(groupId))
    .field('name', name)
    .field('category', 'series')
    .field('roomType', 'upload')
    .file('video', await tinyVideo())
  response.assertStatus(200)
  return response.body().data.room
}

test.group('Watch history', (group) => {
  let url = ''
  const open: Socket[] = []
  const joined: string[] = []

  async function socketOf(token: string): Promise<Socket> {
    const socket = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true })
    open.push(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve())
      socket.once('connect_error', (error) => reject(error))
    })
    return socket
  }

  async function join(socket: Socket, slug: string) {
    const users = once(socket, 'room_users')
    joined.push(slug)
    socket.emit('join_room', { roomSlug: slug })
    await users
  }

  group.setup(async () => {
    url = await bootSockets()
  })
  group.each.teardown(async () => {
    for (const socket of open.splice(0)) socket.disconnect()
    await disconnectSockets(joined.splice(0))
  })

  test('the key is the IMDb id when there is one, else the folded name', ({ assert }) => {
    assert.equal(titleKey('Breaking Bad', 'tt0903747'), 'tt0903747')
    assert.equal(titleKey('  Breaking   BAD! ', null), 'breaking bad')
    assert.equal(titleKey('Breaking-Bad', ''), 'breaking bad')
    assert.equal(titleKey('لعبة الحبار', undefined), 'لعبة الحبار')
  })

  test('joining twice keeps one row; the next episode adds one; rows stay after the room is deleted and made again', async ({
    client,
    assert,
  }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const show = `${TEST_PREFIX} show ${uniq()}`
    const room = await createSeriesRoom(client, owner.token, owner.group.id, `${show} — S1E1 (Pilot)`)

    // The same user joins from two connections, and a second user joins once.
    await join(await socketOf(owner.token), room.slug)
    await join(await socketOf(owner.token), room.slug)
    await join(await socketOf(member.token), room.slug)
    let mine = await waitRows(owner.user.id, 1)
    await new Promise((r) => setTimeout(r, 150))
    mine = await rowsOf(owner.user.id)
    assert.lengthOf(mine, 1)
    assert.include(mine[0], { title: show, episode: 'S1E1 (Pilot)', group_id: owner.group.id, title_key: titleKey(show) })
    assert.lengthOf(await waitRows(member.user.id, 1), 1)

    // The room moves to a second episode: everyone in it gets that episode once.
    const add = await client
      .post(`/api/rooms/${room.slug}/episodes`)
      .bearerToken(owner.token)
      .field('title', 'S1E2 (Second)')
      .file('video', await tinyVideo())
    add.assertStatus(200)
    const list = await client.get(`/api/rooms/${room.slug}/episodes`).bearerToken(owner.token)
    const second = list.body().data.items.find((e: any) => e.title === 'S1E2 (Second)')
    const play = await client.post(`/api/rooms/${room.slug}/episodes/${second.id}/play`).bearerToken(owner.token)
    play.assertStatus(200)
    mine = await waitRows(owner.user.id, 2)
    assert.deepEqual(mine.map((r) => r.episode), ['S1E1 (Pilot)', 'S1E2 (Second)'])
    assert.lengthOf(await waitRows(member.user.id, 2), 2)

    // Deleting the room keeps the log.
    for (const socket of open.splice(0)) socket.disconnect()
    await disconnectSockets(joined.splice(0))
    const removed = await client.delete(`/api/rooms/${room.slug}`).bearerToken(owner.token)
    removed.assertStatus(200)
    assert.lengthOf(await rowsOf(owner.user.id), 2)
    assert.lengthOf(await rowsOf(member.user.id), 2)

    // The same show made again: the old row is reused, only its time moves.
    const again = await createSeriesRoom(client, owner.token, owner.group.id, `${show} — S1E1 (Pilot)`)
    await join(await socketOf(owner.token), again.slug)
    await new Promise((r) => setTimeout(r, 300))
    mine = await rowsOf(owner.user.id)
    assert.lengthOf(mine, 2)
    assert.isTrue(String(mine[0].last_watched_at) >= String(mine[0].first_watched_at))
  })

  test('GET /api/auth/watched: my own titles, each once, and nobody else\'s', async ({ client, assert }) => {
    const owner = await makeOwner()
    const other = await makeOwner()
    const show = `${TEST_PREFIX} show ${uniq()}`
    const room = await createSeriesRoom(client, owner.token, owner.group.id, `${show} — S1E1 (Pilot)`)
    await join(await socketOf(owner.token), room.slug)
    await waitRows(owner.user.id, 1)
    const add = await client
      .post(`/api/rooms/${room.slug}/episodes`)
      .bearerToken(owner.token)
      .field('title', 'S1E2 (Second)')
      .file('video', await tinyVideo())
    add.assertStatus(200)
    const list = await client.get(`/api/rooms/${room.slug}/episodes`).bearerToken(owner.token)
    const second = list.body().data.items.find((e: any) => e.title === 'S1E2 (Second)')
    await client.post(`/api/rooms/${room.slug}/episodes/${second.id}/play`).bearerToken(owner.token)
    await waitRows(owner.user.id, 2)

    const mine = await client.get('/api/auth/watched').bearerToken(owner.token)
    mine.assertStatus(200)
    // Two episodes of one show: the show is listed once.
    assert.deepEqual(mine.body().data.titles, [show])

    const theirs = await client.get('/api/auth/watched').bearerToken(other.token)
    assert.deepEqual(theirs.body().data.titles, [])
    const nobody = await client.get('/api/auth/watched')
    nobody.assertStatus(401)
  })

  test('a movie room is one row with an empty episode', async ({ client, assert }) => {
    const owner = await makeOwner()
    const name = `${TEST_PREFIX} movie ${uniq()}`
    const response = await client
      .post('/api/rooms')
      .bearerToken(owner.token)
      .json({ groupId: owner.group.id, name, roomType: 'empty', category: 'movies' })
    response.assertStatus(200)
    const slug = response.body().data.room.slug
    await join(await socketOf(owner.token), slug)
    for (const socket of open.splice(0)) socket.disconnect()
    await disconnectSockets(joined.splice(0))
    await join(await socketOf(owner.token), slug)
    await new Promise((r) => setTimeout(r, 300))
    const rows = await rowsOf(owner.user.id)
    assert.lengthOf(rows, 1)
    assert.include(rows[0], { title: name, episode: '' })
  })
})
