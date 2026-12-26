import { test } from '@japa/runner'
import edge from 'edge.js'
import Report from '#models/report'
import { createEmptyRoom, makeMember, makeOwner, makeUser } from '#tests/helpers'
import { botSay, roomChatTail } from '#start/socket'

/*
| Reports: a user reports a message or a room; the admin page lists it with
| the message's own text, kept in the report.
*/

test.group('Reports', () => {
  test('a message report keeps the text and the sender; a room report needs no message', async ({ client, assert }) => {
    const owner = await makeOwner()
    const friend = await makeMember(owner.group)
    const room = await createEmptyRoom(client, owner.token, owner.group.id)

    // A line in the room's chat (said by the room's assistant, to need no socket here).
    botSay(room.slug, 'something rude')
    const said = roomChatTail(room.slug, 1)[0]

    const report = (body: Record<string, unknown>, token = friend.token) =>
      client.post(`/api/rooms/${room.slug}/report`).bearerToken(token).json(body)

    ;(await report({ messageId: said.id, reason: '  not   okay ' })).assertStatus(200)
    // The same report twice is one row.
    ;(await report({ messageId: said.id })).assertStatus(200)
    ;(await report({ reason: 'wrong room name' })).assertStatus(200)
    ;(await report({ messageId: 'no-such-message' })).assertStatus(404)
    // Someone who cannot open the room cannot report in it.
    ;(await report({}, (await makeUser()).token)).assertStatus(404)

    const rows = await Report.query().where('room_slug', room.slug).orderBy('id', 'asc')
    assert.lengthOf(rows, 2)
    assert.include(rows[0].serialize(), {
      kind: 'message',
      messageText: 'something rude',
      targetUserId: null,
      targetName: said.name,
      reporterId: friend.user.id,
      reason: 'not okay',
      status: 'open',
    })
    assert.equal(rows[1].kind, 'room')
    assert.isNull(rows[1].messageId)

    // The admin page shows it, and a decision moves it out of "Open".
    const { default: AdminReportsController } = await import('#controllers/admin/reports_controller')
    const page = async (show: string) =>
      (await new AdminReportsController().index({
        request: { input: (k: string) => (k === 'show' ? show : undefined) },
        view: edge.createRenderer().share({ csrfField: () => '', flashMessages: { has: () => false, get: () => null } }),
      } as any)) as string
    const open = await page('open')
    assert.include(open, 'something rude')
    assert.include(open, 'not okay')
    assert.include(open, room.name)

    rows[0].status = 'reviewed'
    await rows[0].save()
    assert.notInclude(await page('open'), 'something rude')
    assert.include(await page('reviewed'), 'something rude')
  })

  test('one account can send only ten reports an hour', async ({ client }) => {
    const owner = await makeOwner()
    const room = await createEmptyRoom(client, owner.token, owner.group.id)
    for (let i = 0; i < 10; i++) {
      ;(await client.post(`/api/rooms/${room.slug}/report`).bearerToken(owner.token).json({ reason: `r${i}` })).assertStatus(200)
    }
    ;(await client.post(`/api/rooms/${room.slug}/report`).bearerToken(owner.token).json({ reason: 'more' })).assertStatus(429)
  })
})
