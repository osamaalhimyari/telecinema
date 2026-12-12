import { randomBytes } from 'node:crypto'
import { isSocketOnlyToken } from '#services/web_socket_token'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import Room from '#models/room'
import User from '#models/user'
import Group from '#models/group'
import GroupMember, { type GroupRole } from '#models/group_member'
import { getSettingSync } from '#services/app_settings'
import env from '#start/env'

/**
 * The single place that answers "may this user see this group / room?".
 * Every REST route, media route and the socket go through here, so the rule
 * cannot drift between them.
 *
 * Group membership per user is cached for 60 s (range and HLS requests repeat
 * many times per second); every membership change calls `forgetUser` /
 * `forgetGroup`.
 */

const TTL_MS = 60_000
const memberCache = new Map<number, { ids: Set<number>; at: number }>()

/** Ids of every group the user is a member of. */
export async function userGroupIds(userId: number): Promise<Set<number>> {
  const hit = memberCache.get(userId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.ids
  const rows = await GroupMember.query().where('user_id', userId).select('group_id')
  const ids = new Set(rows.map((r) => r.groupId))
  memberCache.set(userId, { ids, at: Date.now() })
  return ids
}

export function forgetUser(userId: number) {
  memberCache.delete(userId)
}

export async function forgetGroup(groupId: number) {
  const rows = await GroupMember.query().where('group_id', groupId).select('user_id')
  for (const r of rows) memberCache.delete(r.userId)
}

export async function isMember(userId: number, groupId: number | null): Promise<boolean> {
  if (groupId === null) return false
  return (await userGroupIds(userId)).has(groupId)
}

export async function memberRole(userId: number, groupId: number): Promise<GroupRole | null> {
  const row = await GroupMember.query().where({ group_id: groupId, user_id: userId }).first()
  return row?.role ?? null
}

/** Group by id, only when the user is a member (else null — never reveal it exists). */
export async function findGroupForUser(id: number, user: User): Promise<Group | null> {
  if (!Number.isInteger(id) || !(await isMember(user.id, id))) return null
  return Group.find(id)
}

/**
 * Whether sign-in is required. Off only during the rollout window, when
 * requests without a token behave exactly as before accounts existed.
 */
export function authEnforced(): boolean {
  return getSettingSync<boolean>('security', 'enforce_auth')
}

/**
 * The caller of an /api route: the Bearer-token user (app) or, for the
 * website's own pages, the session user the `apiAuth` middleware accepted.
 */
export function apiUser(ctx: HttpContext): User | null {
  const api = ctx.auth.use('api').user
  const tokenUser = api && !isSocketOnlyToken(api) ? (api as unknown as User) : undefined
  return (tokenUser ?? ctx.sessionApiUser ?? null) as User | null
}

/**
 * The caller of an HTTP request: the `api` token user (app) or the `web`
 * session user (website). Null when neither is present.
 */
export async function requestUser(ctx: HttpContext): Promise<User | null> {
  const user = await resolveRequestUser(ctx)
  return user && !user.isBlocked ? user : null
}

async function resolveRequestUser(ctx: HttpContext): Promise<User | null> {
  const api = ctx.auth.use('api')
  // The web page's socket-only token never counts as an API user.
  if (api.user && !isSocketOnlyToken(api.user)) return api.user as unknown as User
  if (!api.user && ctx.request.header('authorization')) {
    if ((await api.check()) && !isSocketOnlyToken(api.user)) return api.user as unknown as User
  }
  const web = ctx.auth.use('web')
  if (web.user) return (web.user ?? null) as unknown as User
  if (await web.check()) return (web.user ?? null) as unknown as User
  return null
}

/**
 * The visibility scope of a request:
 *   - `{ user }`         → group-scoped
 *   - `{ user: null }`   → legacy open mode (only when sign-in is not enforced)
 * Callers must have run the `apiAuth` middleware, which refuses a missing user
 * when enforcement is on.
 */
export async function canSeeRoom(user: User | null, room: Room): Promise<boolean> {
  if (!user) return !authEnforced()
  return isMember(user.id, room.groupId)
}

/** Room by slug when the caller may see it, else null (respond 404). */
export async function findRoomForUser(slug: string, user: User | null): Promise<Room | null> {
  const room = await Room.findBy('slug', String(slug))
  if (!room) return null
  return (await canSeeRoom(user, room)) ? room : null
}

/** May the user manage (move/delete) the room: its creator or its group owner. */
export async function canManageRoom(user: User, room: Room): Promise<boolean> {
  if (room.createdBy === user.id) return true
  if (room.groupId === null) return false
  return (await memberRole(user.id, room.groupId)) === 'owner'
}

/**
 * The room's host: the user who created it (not the group owner). Rooms from
 * before creators were recorded fall back to the manager rule.
 */
export async function isRoomHost(user: User, room: Room): Promise<boolean> {
  if (room.createdBy !== null && room.createdBy !== undefined) return room.createdBy === user.id
  return canManageRoom(user, room)
}

/** Random URL-safe invite code. */
export function newInviteCode(): string {
  return randomBytes(12).toString('base64url')
}

/**
 * Creates a group with [owner] as its owner member, in one transaction.
 */
export async function createGroup(name: string, owner: User): Promise<Group> {
  const group = await db.transaction(async (trx) => {
    const g = await Group.create({ name, ownerId: owner.id, isLegacy: false }, { client: trx })
    await GroupMember.create({ groupId: g.id, userId: owner.id, role: 'owner' }, { client: trx })
    return g
  })
  forgetUser(owner.id)
  return group
}

/**
 * Public base URL used in shared links (group invites, room share links):
 * `APP_URL` without a trailing slash.
 */
export function publicBaseUrl(): string {
  return String(env.get('APP_URL') ?? '').replace(/\/+$/, '')
}
