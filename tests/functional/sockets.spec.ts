import { test } from '@japa/runner'
import { io as connect, type Socket } from 'socket.io-client'
import { bootSockets, createEmptyRoom, disconnectSockets, makeMember, makeOwner } from '#tests/helpers'

/** Resolves with the first [event] the socket receives (or fails after 5 s). */
function once<T = any>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${event}" within 5 s`)), 5000)
    socket.once(event, (payload: T) => {
      clearTimeout(timer)
      resolve(payload)
    })
  })
}

test.group('Room sockets / chat', (group) => {
  let url = ''
  const open: Socket[] = []
  const joined: string[] = []

  /** A connected client, signed in with an API token like the app. */
  async function client(token?: string): Promise<Socket> {
    const socket = connect(url, {
      auth: token ? { token } : {},
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    })
    open.push(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve())
      socket.once('connect_error', (error) => reject(error))
    })
    return socket
  }

  /** Joins the room and waits until the server has finished the join. */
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

  test("two members in a room exchange a chat message that carries the sender's user id", async ({ client: http, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(http, owner.token, owner.group.id)

    const a = await client(owner.token)
    const b = await client(member.token)
    await join(a, room.slug)
    await join(b, room.slug)

    const atB = once(b, 'chat')
    const atA = once(a, 'chat')
    a.emit('chat', { text: '  hello   there ', clientId: 'msg-1' })
    const [received, echo] = await Promise.all([atB, atA])

    assert.include(received, {
      text: 'hello there',
      userId: owner.user.id,
      name: owner.user.displayName.slice(0, 30),
      clientId: 'msg-1',
    })
    assert.isString(received.id)
    assert.isNumber(received.ts)
    // The sender gets the same message back (its confirmation).
    assert.deepEqual(echo, received)

    // And the reply carries the other user's id.
    const reply = once(a, 'chat')
    b.emit('chat', { text: 'hi' })
    assert.include(await reply, { text: 'hi', userId: member.user.id })
  })

  test("an answer sent as the assistant is shown as Moby's, not the sender's", async ({ client: http, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(http, owner.token, owner.group.id)
    const a = await client(owner.token)
    const b = await client(member.token)
    await join(a, room.slug)
    await join(b, room.slug)

    const atB = once(b, 'chat')
    a.emit('chat', { text: 'Bryan Cranston plays Walter White.', bot: 'moby' })
    const received = await atB
    assert.include(received, { name: 'Moby', userId: null, bot: true, text: 'Bryan Cranston plays Walter White.' })

    // Anything else in `bot` is an ordinary message.
    const plain = once(b, 'chat')
    a.emit('chat', { text: 'hi', bot: 'someone' })
    const normal = await plain
    assert.equal(normal.userId, owner.user.id)
    assert.notProperty(normal, 'bot')
  })

  test('someone who joins later gets the earlier messages, with user ids', async ({ client: http, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(http, owner.token, owner.group.id)
    const a = await client(owner.token)
    await join(a, room.slug)
    const sent = once(a, 'chat')
    a.emit('chat', { text: 'first!' })
    await sent

    const b = await client(member.token)
    const history = once<{ messages: any[] }>(b, 'chat_history')
    joined.push(room.slug)
    b.emit('join_room', { roomSlug: room.slug })
    const { messages } = await history
    assert.lengthOf(messages, 1)
    assert.include(messages[0], { text: 'first!', userId: owner.user.id })
  })

  test('take everyone to another room: every viewer is told, only with the privilege, only inside the group', async ({ client: http, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const room = await createEmptyRoom(http, owner.token, owner.group.id)
    const next = await createEmptyRoom(http, owner.token, owner.group.id)
    const other = await makeOwner()
    const foreign = await createEmptyRoom(http, other.token, other.group.id)

    const a = await client(owner.token)
    const b = await client(member.token)
    await join(a, room.slug)
    await join(b, room.slug)

    // A member without the privilege is refused, and nobody is moved.
    const refused = await http
      .post(`/api/rooms/${room.slug}/transfer`)
      .bearerToken(member.token)
      .json({ target: next.slug })
    refused.assertStatus(403)

    // A room of another group, the room itself and a missing room are refused.
    for (const target of [foreign.slug, room.slug, 'zztest-no-such-room', '']) {
      const bad = await http.post(`/api/rooms/${room.slug}/transfer`).bearerToken(owner.token).json({ target })
      bad.assertStatus(404)
    }

    // The creator may; both viewers are told where to go.
    const atA = once(a, 'room_transfer')
    const atB = once(b, 'room_transfer')
    const ok = await http.post(`/api/rooms/${room.slug}/transfer`).bearerToken(owner.token).json({ target: next.slug })
    ok.assertStatus(200)
    assert.include(await atA, { slug: next.slug })
    assert.include(await atB, { slug: next.slug })

    // With the privilege a member may too. An app that only knows the five
    // older privileges saves without it and does not switch it off.
    const give = await http
      .put(`/api/rooms/${room.slug}/permissions`)
      .bearerToken(owner.token)
      .json({ all: { transfer: true } })
    give.assertStatus(200)
    const older = await http
      .put(`/api/rooms/${room.slug}/permissions`)
      .bearerToken(owner.token)
      .json({ all: { control: true, add: false, edit: false, subtitles: true, delete: false } })
    assert.isTrue(older.body().data.all.transfer)
    const again = once(a, 'room_transfer')
    const byMember = await http
      .post(`/api/rooms/${room.slug}/transfer`)
      .bearerToken(member.token)
      .json({ target: next.slug })
    byMember.assertStatus(200)
    assert.include(await again, { slug: next.slug })
  })

  test('a connection without a valid token is refused', async ({ assert }) => {
    await assert.rejects(() => client(), 'unauthenticated')
    await assert.rejects(() => client('oat_not-a-real-token'), 'unauthenticated')
  })

  test('a user outside the group cannot join the room and receives none of its chat', async ({ client: http, assert }) => {
    const owner = await makeOwner()
    const stranger = await makeOwner()
    const room = await createEmptyRoom(http, owner.token, owner.group.id)

    const a = await client(owner.token)
    await join(a, room.slug)
    const s = await client(stranger.token)
    const denied = once(s, 'room_access_denied')
    s.emit('join_room', { roomSlug: room.slug })
    assert.deepEqual(await denied, { slug: room.slug })

    let leaked = false
    s.on('chat', () => (leaked = true))
    const echo = once(a, 'chat')
    a.emit('chat', { text: 'members only' })
    s.emit('chat', { text: 'let me in' })
    await echo
    await new Promise((r) => setTimeout(r, 150))
    assert.isFalse(leaked)
  })
})
