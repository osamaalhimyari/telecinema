import type Room from '#models/room'
import type User from '#models/user'
import { canManageRoom, isRoomHost } from '#services/access'

/*
|--------------------------------------------------------------------------
| Room privileges — what members other than the creator may do
|--------------------------------------------------------------------------
|
| The creator always may do everything. Other members get the "all members"
| set, or their own set when the creator gave them one:
|
|   control   — play / pause / seek / speed, switch episode
|   add       — add videos and episodes (also a video to an empty room)
|   edit      — rename / delete episodes, delete the room's video
|   subtitles — change the room's general subtitle and its settings
|   delete    — delete the whole room (the group owner always may too)
|   transfer  — take everyone in the room to another room of the group
|
| `all.control` is kept in `rooms.host_only` (inverted) so app versions that
| only know the host-only switch keep working; the rest is JSON in
| `rooms.member_permissions`.
*/

export const ROOM_ACTIONS = ['control', 'add', 'edit', 'subtitles', 'delete', 'transfer'] as const
export type RoomAction = (typeof ROOM_ACTIONS)[number]
export type ActionSet = Record<RoomAction, boolean>

export interface RoomPermissions {
  all: ActionSet
  /** Members whose set differs from `all`, keyed by user id. */
  users: Record<string, ActionSet>
}

function parse(raw: string | null): { all?: Partial<ActionSet>; users?: Record<string, Partial<ActionSet>> } {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

function fill(src: Partial<ActionSet> | undefined, base: ActionSet): ActionSet {
  const out = { ...base }
  for (const a of ROOM_ACTIONS) if (typeof src?.[a] === 'boolean') out[a] = src[a] as boolean
  return out
}

/** The room's privileges with defaults filled in (members: playback and general subtitle on, add/edit/delete off). */
export function readPermissions(room: Room): RoomPermissions {
  const stored = parse(room.memberPermissions)
  const all = fill(stored.all, { control: true, add: false, edit: false, subtitles: true, delete: false, transfer: false })
  all.control = !room.hostOnly
  const users: Record<string, ActionSet> = {}
  for (const [id, set] of Object.entries(stored.users ?? {})) {
    if (/^\d+$/.test(id) && set && typeof set === 'object') users[id] = fill(set, all)
  }
  return { all, users }
}

/** What [userId] (not the creator) may do in the room. */
export function memberActions(perms: RoomPermissions, userId: number): ActionSet {
  return perms.users[String(userId)] ?? perms.all
}

/**
 * May [user] do [action] in [room]? The creator always may. No user (legacy
 * open mode, sign-in not enforced) follows "all members".
 */
export async function canDo(user: User | null, room: Room, action: RoomAction): Promise<boolean> {
  if (!user) return readPermissions(room).all[action]
  if (await isRoomHost(user, room)) return true
  return memberActions(readPermissions(room), user.id)[action]
}

/**
 * May [user] delete the whole room: its creator, the group owner, or a member
 * with the `delete` privilege. No user (legacy open mode): anyone, as before.
 */
export async function canDeleteRoom(user: User | null, room: Room): Promise<boolean> {
  if (!user) return true
  return (await canManageRoom(user, room)) || (await canDo(user, room, 'delete'))
}

/**
 * The old host-only switch (app versions without the privileges screen): sets
 * playback for "all members" and for every member with their own set.
 */
export function setHostOnly(room: Room, hostOnly: boolean): void {
  const { all, users } = readPermissions(room)
  all.control = !hostOnly
  for (const set of Object.values(users)) set.control = !hostOnly
  room.hostOnly = hostOnly
  room.memberPermissions = JSON.stringify({ all, users })
}

/**
 * Stores privileges from a request body `{ all, users }`. Only ids in
 * [memberIds] are kept, and a member whose set equals `all` is dropped (they
 * simply follow "all members"). An action missing from a member's set (an app
 * version that doesn't know it) keeps its stored value. Sets `hostOnly` from
 * `all.control`.
 */
export function writePermissions(room: Room, body: unknown, memberIds: number[]): RoomPermissions {
  const input = (body && typeof body === 'object' ? body : {}) as { all?: unknown; users?: unknown }
  const current = readPermissions(room)
  const all = fill(input.all as Partial<ActionSet>, current.all)
  const users: Record<string, ActionSet> = {}
  const allowed = new Set(memberIds.map(String))
  const rawUsers = input.users && typeof input.users === 'object' ? (input.users as Record<string, unknown>) : {}
  for (const [id, set] of Object.entries(rawUsers)) {
    if (!allowed.has(id) || !set || typeof set !== 'object') continue
    const full = fill(set as Partial<ActionSet>, { ...all, ...current.users[id] })
    if (ROOM_ACTIONS.some((a) => full[a] !== all[a])) users[id] = full
  }
  room.hostOnly = !all.control
  room.memberPermissions = JSON.stringify({ all, users })
  return { all, users }
}
