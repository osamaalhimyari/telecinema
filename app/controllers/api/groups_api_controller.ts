import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import Group from '#models/group'
import GroupMember from '#models/group_member'
import Room from '#models/room'
import { groupNameValidator, joinGroupValidator, updateGroupValidator } from '#validators/group'
import {
  createGroup,
  findGroupForUser,
  forgetGroup,
  forgetUser,
  memberRole,
  newInviteCode,
  userGroupIds,
  apiUser,
  publicBaseUrl,
} from '#services/access'
import { kickUserFromGroup } from '#start/socket'

const notFound = (response: HttpContext['response']) =>
  response.status(404).json({ success: false, message: 'group_not_found' })

/**
 * Private groups for the Flutter app. A user only ever sees groups they are a
 * member of; any other id answers 404 so a group's existence is not revealed.
 * Membership is by invite code only.
 */
export default class GroupsApiController {
  /** Groups always need an account (also when sign-in is not enforced). */
  private user(ctx: HttpContext): User | null {
    return apiUser(ctx)
  }

  /** Member summaries for many groups in one query (no per-group loop). */
  private async summaries(groupIds: number[], userId: number) {
    if (groupIds.length === 0) return []
    const groups = await Group.query().whereIn('id', groupIds).orderBy('id', 'asc')
    const members = await GroupMember.query()
      .whereIn('group_id', groupIds)
      .preload('user')
      .orderBy('id', 'asc')
    const roomCounts = await db
      .from('rooms')
      .whereIn('group_id', groupIds)
      .groupBy('group_id')
      .select('group_id')
      .count('* as total')
    const roomsBy = new Map(roomCounts.map((r) => [Number(r.group_id), Number(r.total)]))

    return groups.map((g) => {
      const mine = members.filter((m) => m.groupId === g.id)
      const me = mine.find((m) => m.userId === userId)
      return {
        id: g.id,
        name: g.name,
        isPublic: !!g.isPublic,
        role: me?.role ?? 'member',
        muted: !!me?.muted,
        memberCount: mine.length,
        roomCount: roomsBy.get(g.id) ?? 0,
        members: mine.slice(0, 5).map((m) => ({
          id: m.user.id,
          name: m.user.displayName,
          avatarUrl: m.user.avatarUrl,
        })),
      }
    })
  }

  /** GET /api/groups — my groups. */
  async index(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const rows = await GroupMember.query().where('user_id', user.id).select('group_id')
    const data = await this.summaries(
      rows.map((r) => r.groupId),
      user.id
    )
    return ctx.response.json({ success: true, data: { groups: data } })
  }

  /** POST /api/groups { name } — the caller becomes owner. */
  async store(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const { name } = await ctx.request.validateUsing(groupNameValidator)
    const group = await createGroup(name, user)
    const [summary] = await this.summaries([group.id], user.id)
    return ctx.response.json({ success: true, data: { group: summary } })
  }

  /** GET /api/groups/:id — group + full member list (+ invite code for the owner). */
  async show(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const group = await findGroupForUser(Number(ctx.params.id), user)
    if (!group) return notFound(ctx.response)
    const [summary] = await this.summaries([group.id], user.id)
    const members = await GroupMember.query()
      .where('group_id', group.id)
      .preload('user')
      .orderBy('id', 'asc')
    const isOwner = summary.role === 'owner'
    return ctx.response.json({
      success: true,
      data: {
        group: {
          ...summary,
          isLegacy: !!group.isLegacy,
          members: members.map((m) => ({
            id: m.user.id,
            name: m.user.displayName,
            avatarUrl: m.user.avatarUrl,
            role: m.role,
          })),
          invite:
            isOwner && group.inviteCode
              ? { code: group.inviteCode, url: this.inviteUrl(group.inviteCode) }
              : null,
        },
      },
    })
  }

  /**
   * PATCH /api/groups/:id { name?, isPublic? } — owner only. The legacy group
   * can never be public (409 `legacy_group_cannot_be_public`).
   */
  async update(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const group = await findGroupForUser(Number(ctx.params.id), user)
    if (!group) return notFound(ctx.response)
    if ((await memberRole(user.id, group.id)) !== 'owner') {
      return ctx.response.status(403).json({ success: false, message: 'not_group_owner' })
    }
    const { name, isPublic } = await ctx.request.validateUsing(updateGroupValidator)
    if (isPublic === true && group.isLegacy) {
      return ctx.response.status(409).json({ success: false, message: 'legacy_group_cannot_be_public' })
    }
    if (name !== undefined) group.name = name
    if (isPublic !== undefined) group.isPublic = isPublic
    await group.save()
    return ctx.response.json({ success: true })
  }

  /** DELETE /api/groups/:id — owner only, and only when it has no rooms. */
  async destroy(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const group = await findGroupForUser(Number(ctx.params.id), user)
    if (!group) return notFound(ctx.response)
    if ((await memberRole(user.id, group.id)) !== 'owner') {
      return ctx.response.status(403).json({ success: false, message: 'not_group_owner' })
    }
    if (await Room.query().where('group_id', group.id).first()) {
      return ctx.response.status(409).json({ success: false, message: 'group_not_empty' })
    }
    await forgetGroup(group.id)
    await db.from('favorites').where('group_id', group.id).delete()
    await group.delete()
    return ctx.response.json({ success: true })
  }

  /** POST /api/groups/:id/invite — create or regenerate the invite code (owner). */
  async invite(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const group = await findGroupForUser(Number(ctx.params.id), user)
    if (!group) return notFound(ctx.response)
    if ((await memberRole(user.id, group.id)) !== 'owner') {
      return ctx.response.status(403).json({ success: false, message: 'not_group_owner' })
    }
    group.inviteCode = newInviteCode()
    await group.save()
    return ctx.response.json({
      success: true,
      data: { code: group.inviteCode, url: this.inviteUrl(group.inviteCode) },
    })
  }

  /** DELETE /api/groups/:id/invite — turn invites off (owner). */
  async revokeInvite(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const group = await findGroupForUser(Number(ctx.params.id), user)
    if (!group) return notFound(ctx.response)
    if ((await memberRole(user.id, group.id)) !== 'owner') {
      return ctx.response.status(403).json({ success: false, message: 'not_group_owner' })
    }
    group.inviteCode = null
    await group.save()
    return ctx.response.json({ success: true })
  }

  /** POST /api/groups/join { code } — join by invite code or link. Idempotent. */
  async join(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const { code: raw } = await ctx.request.validateUsing(joinGroupValidator)
    const code = raw.includes('/join/') ? raw.split('/join/').pop()!.split(/[?#/]/)[0] : raw
    const group = await Group.query().where('invite_code', code).first()
    if (!group) {
      return ctx.response.status(404).json({ success: false, message: 'invalid_invite' })
    }
    const existing = await GroupMember.query().where({ group_id: group.id, user_id: user.id }).first()
    if (!existing) {
      await GroupMember.create({ groupId: group.id, userId: user.id, role: 'member' })
      forgetUser(user.id)
    }
    const [summary] = await this.summaries([group.id], user.id)
    return ctx.response.json({ success: true, data: { group: summary } })
  }

  /**
   * GET /api/groups/public — every public group, newest first, with whether
   * the caller is already a member (and their role).
   */
  async publicIndex(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const rows = await Group.query()
      .where('is_public', true)
      .where('is_legacy', false)
      .orderBy('id', 'desc')
      .select('id')
    const ids = rows.map((g) => g.id)
    const mine = await userGroupIds(user.id)
    const list = await this.summaries(ids, user.id)
    const byId = new Map(list.map((g) => [g.id, g]))
    const groups = ids
      .map((id) => byId.get(id))
      .filter((g): g is NonNullable<typeof g> => !!g)
      .map((g) => ({
        ...g,
        isPublic: true,
        isMember: mine.has(g.id),
        role: mine.has(g.id) ? g.role : null,
      }))
    return ctx.response.json({ success: true, data: { groups } })
  }

  /**
   * POST /api/groups/:id/join — join a public group as a member, no invite.
   * Not public (or missing) → 404 `group_not_found`. Already a member → just
   * the summary.
   */
  async joinPublic(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const id = Number(ctx.params.id)
    const group = Number.isInteger(id) ? await Group.find(id) : null
    const member = group
      ? await GroupMember.query().where({ group_id: group.id, user_id: user.id }).first()
      : null
    if (!group || (!member && (!group.isPublic || group.isLegacy))) return notFound(ctx.response)
    if (!member) {
      await GroupMember.create({ groupId: group.id, userId: user.id, role: 'member' })
      forgetUser(user.id)
    }
    const [summary] = await this.summaries([group.id], user.id)
    return ctx.response.json({ success: true, data: { group: summary } })
  }

  /**
   * DELETE /api/groups/:id/members/:userId — the owner removes a member, or a
   * member leaves. The owner cannot leave (transfer ownership from the admin
   * panel, or delete the group).
   */
  async removeMember(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const group = await findGroupForUser(Number(ctx.params.id), user)
    if (!group) return notFound(ctx.response)
    const targetId = Number(ctx.params.userId)
    const myRole = await memberRole(user.id, group.id)
    const targetRole = await memberRole(targetId, group.id)
    if (!targetRole) return ctx.response.status(404).json({ success: false, message: 'member_not_found' })
    if (targetRole === 'owner') {
      return ctx.response.status(409).json({ success: false, message: 'owner_cannot_leave' })
    }
    if (targetId !== user.id && myRole !== 'owner') {
      return ctx.response.status(403).json({ success: false, message: 'not_group_owner' })
    }
    await GroupMember.query().where({ group_id: group.id, user_id: targetId }).delete()
    forgetUser(targetId)
    await kickUserFromGroup(targetId, group.id)
    return ctx.response.json({ success: true })
  }

  private inviteUrl(code: string) {
    return `${publicBaseUrl()}/join/${code}`
  }
}
