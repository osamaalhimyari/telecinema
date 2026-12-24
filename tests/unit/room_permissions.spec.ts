import { test } from '@japa/runner'
import type Room from '#models/room'
import { memberActions, readPermissions, setHostOnly, writePermissions } from '#services/room_permissions'

/** Only the two columns the helpers read. */
function room(hostOnly = false, memberPermissions: string | null = null): Room {
  return { hostOnly, memberPermissions } as unknown as Room
}

test.group('room permissions', () => {
  test('defaults: members may control playback and subtitles, nothing else', ({ assert }) => {
    const perms = readPermissions(room())
    assert.deepEqual(perms.all, { control: true, add: false, edit: false, subtitles: true, delete: false, transfer: false })
    assert.deepEqual(perms.users, {})
  })

  test('host-only switches playback off for everyone', ({ assert }) => {
    assert.isFalse(readPermissions(room(true)).all.control)
    // ...even when the stored JSON still says control is on.
    assert.isFalse(readPermissions(room(true, JSON.stringify({ all: { control: true } }))).all.control)
  })

  test('broken JSON falls back to the defaults', ({ assert }) => {
    assert.isFalse(readPermissions(room(false, '{oops')).all.add)
  })

  test('a member with their own set uses it, the others follow "all"', ({ assert }) => {
    const r = room()
    writePermissions(r, { all: { add: false }, users: { 7: { add: true }, 99: { add: true } } }, [7, 8])
    const perms = readPermissions(r)
    assert.isTrue(memberActions(perms, 7).add)
    assert.isFalse(memberActions(perms, 8).add)
    // 99 is not a member of the group: dropped.
    assert.notProperty(perms.users, '99')
  })

  test('a member whose set equals "all" is not stored', ({ assert }) => {
    const r = room()
    const saved = writePermissions(r, { all: { add: true }, users: { 7: { add: true } } }, [7])
    assert.deepEqual(saved.users, {})
  })

  test('writing "all.control" keeps host_only in step', ({ assert }) => {
    const r = room()
    writePermissions(r, { all: { control: false } }, [])
    assert.isTrue(r.hostOnly)
    setHostOnly(r, false)
    assert.isFalse(r.hostOnly)
    assert.isTrue(readPermissions(r).all.control)
  })
})
