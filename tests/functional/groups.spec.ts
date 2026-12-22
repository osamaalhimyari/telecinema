import { test } from '@japa/runner'
import GroupMember from '#models/group_member'
import { createEmptyRoom, makeMember, makeOwner, makeUser, uniq } from '#tests/helpers'

test.group('Groups', () => {
  test('every route needs sign-in', async ({ client }) => {
    ;(await client.get('/api/groups')).assertStatus(401)
    ;(await client.post('/api/groups').json({ name: 'x' })).assertStatus(401)
    ;(await client.get('/api/groups/1')).assertStatus(401)
  })

  test('create: the caller becomes the owner and the group is listed', async ({ client, assert }) => {
    const { user, token } = await makeUser()
    const name = `Movie night ${uniq()}`
    const created = await client.post('/api/groups').bearerToken(token).json({ name })
    created.assertStatus(200)
    const group = created.body().data.group
    assert.include(group, { name, role: 'owner', memberCount: 1, roomCount: 0, isPublic: false, muted: false })
    assert.deepEqual(group.members.map((m: any) => m.id), [user.id])

    const list = await client.get('/api/groups').bearerToken(token)
    list.assertStatus(200)
    assert.deepEqual(list.body().data.groups.map((g: any) => g.id), [group.id])
  })

  test('create: the name is required and at most 60 characters', async ({ client }) => {
    const { token } = await makeUser()
    ;(await client.post('/api/groups').bearerToken(token).json({})).assertStatus(422)
    ;(await client.post('/api/groups').bearerToken(token).json({ name: '   ' })).assertStatus(422)
    ;(await client.post('/api/groups').bearerToken(token).json({ name: 'x'.repeat(61) })).assertStatus(422)
  })

  test("another user's group is invisible: not listed, and 404 on every route", async ({ client, assert }) => {
    const owner = await makeOwner()
    const stranger = await makeOwner()
    const id = owner.group.id

    const list = await client.get('/api/groups').bearerToken(stranger.token)
    assert.deepEqual(list.body().data.groups.map((g: any) => g.id), [stranger.group.id])

    const calls = [
      client.get(`/api/groups/${id}`),
      client.patch(`/api/groups/${id}`).json({ name: 'taken over' }),
      client.delete(`/api/groups/${id}`),
      client.post(`/api/groups/${id}/invite`),
      client.delete(`/api/groups/${id}/invite`),
      client.post(`/api/groups/${id}/join`),
      client.delete(`/api/groups/${id}/members/${owner.user.id}`),
    ]
    for (const call of calls) {
      const response = await call.bearerToken(stranger.token)
      response.assertStatus(404)
      response.assertBodyContains({ message: 'group_not_found' })
    }
    await owner.group.refresh()
    assert.notEqual(owner.group.name, 'taken over')
  })

  test('show: members with roles; the invite code only for the owner', async ({ client, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const invite = await client.post(`/api/groups/${owner.group.id}/invite`).bearerToken(owner.token)
    const code = invite.body().data.code

    const asOwner = await client.get(`/api/groups/${owner.group.id}`).bearerToken(owner.token)
    asOwner.assertStatus(200)
    const group = asOwner.body().data.group
    assert.equal(group.role, 'owner')
    assert.equal(group.memberCount, 2)
    assert.deepEqual(
      group.members.map((m: any) => [m.id, m.role]),
      [
        [owner.user.id, 'owner'],
        [member.user.id, 'member'],
      ]
    )
    assert.equal(group.invite.code, code)

    const asMember = await client.get(`/api/groups/${owner.group.id}`).bearerToken(member.token)
    asMember.assertStatus(200)
    assert.equal(asMember.body().data.group.role, 'member')
    assert.isNull(asMember.body().data.group.invite)
  })

  test('invite: the owner makes a code, others join with the code or the link', async ({ client, assert }) => {
    const owner = await makeOwner()
    const invite = await client.post(`/api/groups/${owner.group.id}/invite`).bearerToken(owner.token)
    invite.assertStatus(200)
    const { code, url } = invite.body().data
    assert.equal(url, `${process.env.APP_URL}/join/${code}`)

    const byCode = await makeUser()
    const joined = await client.post('/api/groups/join').bearerToken(byCode.token).json({ code })
    joined.assertStatus(200)
    assert.include(joined.body().data.group, { id: owner.group.id, role: 'member', memberCount: 2 })

    const byLink = await makeUser()
    const viaLink = await client.post('/api/groups/join').bearerToken(byLink.token).json({ code: `${url}?from=share` })
    viaLink.assertStatus(200)
    assert.equal(viaLink.body().data.group.memberCount, 3)

    // Joining twice changes nothing.
    const again = await client.post('/api/groups/join').bearerToken(byCode.token).json({ code })
    again.assertStatus(200)
    assert.equal(again.body().data.group.memberCount, 3)
    assert.lengthOf(await GroupMember.query().where({ group_id: owner.group.id, user_id: byCode.user.id }), 1)

    // The new member now sees the group.
    ;(await client.get(`/api/groups/${owner.group.id}`).bearerToken(byCode.token)).assertStatus(200)
  })

  test('invite: a wrong code is 404, and a regenerated or revoked code stops working', async ({ client, assert }) => {
    const owner = await makeOwner()
    const joiner = await makeUser()
    const wrong = await client.post('/api/groups/join').bearerToken(joiner.token).json({ code: 'no-such-code' })
    wrong.assertStatus(404)
    wrong.assertBodyContains({ message: 'invalid_invite' })
    ;(await client.post('/api/groups/join').bearerToken(joiner.token).json({ code: 'abc' })).assertStatus(422)

    const first = (await client.post(`/api/groups/${owner.group.id}/invite`).bearerToken(owner.token)).body().data.code
    const second = (await client.post(`/api/groups/${owner.group.id}/invite`).bearerToken(owner.token)).body().data.code
    assert.notEqual(first, second)
    ;(await client.post('/api/groups/join').bearerToken(joiner.token).json({ code: first })).assertStatus(404)

    ;(await client.delete(`/api/groups/${owner.group.id}/invite`).bearerToken(owner.token)).assertStatus(200)
    ;(await client.post('/api/groups/join').bearerToken(joiner.token).json({ code: second })).assertStatus(404)
  })

  test('only the owner may rename, invite, revoke or delete', async ({ client }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const id = owner.group.id
    const calls = [
      client.patch(`/api/groups/${id}`).json({ name: 'mine now' }),
      client.post(`/api/groups/${id}/invite`),
      client.delete(`/api/groups/${id}/invite`),
      client.delete(`/api/groups/${id}`),
    ]
    for (const call of calls) {
      const response = await call.bearerToken(member.token)
      response.assertStatus(403)
      response.assertBodyContains({ message: 'not_group_owner' })
    }
  })

  test('rename by the owner', async ({ client, assert }) => {
    const owner = await makeOwner()
    const name = `Renamed ${uniq()}`
    ;(await client.patch(`/api/groups/${owner.group.id}`).bearerToken(owner.token).json({ name })).assertStatus(200)
    const shown = await client.get(`/api/groups/${owner.group.id}`).bearerToken(owner.token)
    assert.equal(shown.body().data.group.name, name)
  })

  test('public groups: listed to everyone and joinable without an invite; private ones are not', async ({ client, assert }) => {
    const owner = await makeOwner()
    const visitor = await makeUser()
    const id = owner.group.id

    const closed = await client.post(`/api/groups/${id}/join`).bearerToken(visitor.token)
    closed.assertStatus(404)

    ;(await client.patch(`/api/groups/${id}`).bearerToken(owner.token).json({ isPublic: true })).assertStatus(200)
    const listed = await client.get('/api/groups/public').bearerToken(visitor.token)
    listed.assertStatus(200)
    const entry = listed.body().data.groups.find((g: any) => g.id === id)
    assert.include(entry, { isPublic: true, isMember: false, role: null })

    const joined = await client.post(`/api/groups/${id}/join`).bearerToken(visitor.token)
    joined.assertStatus(200)
    assert.include(joined.body().data.group, { role: 'member', memberCount: 2 })
    const after = await client.get('/api/groups/public').bearerToken(visitor.token)
    assert.include(after.body().data.groups.find((g: any) => g.id === id), { isMember: true, role: 'member' })
  })

  test('members: the owner removes a member, who then loses the group', async ({ client }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const id = owner.group.id
    ;(await client.get(`/api/groups/${id}`).bearerToken(member.token)).assertStatus(200)
    ;(await client.delete(`/api/groups/${id}/members/${member.user.id}`).bearerToken(owner.token)).assertStatus(200)
    ;(await client.get(`/api/groups/${id}`).bearerToken(member.token)).assertStatus(404)
    const gone = await client.delete(`/api/groups/${id}/members/${member.user.id}`).bearerToken(owner.token)
    gone.assertStatus(404)
    gone.assertBodyContains({ message: 'member_not_found' })
  })

  test('members: a member may leave, may not remove someone else, and the owner cannot leave', async ({ client }) => {
    const owner = await makeOwner()
    const a = await makeMember(owner.group)
    const b = await makeMember(owner.group)
    const id = owner.group.id

    const notYours = await client.delete(`/api/groups/${id}/members/${b.user.id}`).bearerToken(a.token)
    notYours.assertStatus(403)
    notYours.assertBodyContains({ message: 'not_group_owner' })

    const ownerLeaves = await client.delete(`/api/groups/${id}/members/${owner.user.id}`).bearerToken(owner.token)
    ownerLeaves.assertStatus(409)
    ownerLeaves.assertBodyContains({ message: 'owner_cannot_leave' })
    ;(await client.delete(`/api/groups/${id}/members/${owner.user.id}`).bearerToken(a.token)).assertStatus(409)

    ;(await client.delete(`/api/groups/${id}/members/${a.user.id}`).bearerToken(a.token)).assertStatus(200)
    ;(await client.get(`/api/groups/${id}`).bearerToken(a.token)).assertStatus(404)
    ;(await client.get(`/api/groups/${id}`).bearerToken(b.token)).assertStatus(200)
  })

  test('delete: refused while the group has rooms, allowed when empty', async ({ client }) => {
    const owner = await makeOwner()
    const id = owner.group.id
    const room = await createEmptyRoom(client, owner.token, id)
    const busy = await client.delete(`/api/groups/${id}`).bearerToken(owner.token)
    busy.assertStatus(409)
    busy.assertBodyContains({ message: 'group_not_empty' })

    ;(await client.delete(`/api/rooms/${room.slug}`).bearerToken(owner.token)).assertStatus(200)
    ;(await client.delete(`/api/groups/${id}`).bearerToken(owner.token)).assertStatus(200)
    ;(await client.get(`/api/groups/${id}`).bearerToken(owner.token)).assertStatus(404)
  })
})
