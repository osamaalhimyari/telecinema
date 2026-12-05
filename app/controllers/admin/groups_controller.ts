import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import Group from '#models/group'
import GroupMember from '#models/group_member'
import User from '#models/user'
import Room from '#models/room'
import { forgetGroup, forgetUser, newInviteCode } from '#services/access'
import { kickUserFromGroup } from '#start/socket'

const PER_PAGE = 25

/** Admin → Groups: list, rename, change owner, members, invite, delete. */
export default class AdminGroupsController {
  async index({ request, view }: HttpContext) {
    const q = String(request.input('q', '')).trim()
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const query = db
      .from('watch_groups as g')
      .leftJoin('users as o', 'o.id', 'g.owner_id')
      .select('g.id', 'g.name', 'g.is_legacy', 'g.invite_code', 'g.created_at', 'o.email as owner_email', 'o.full_name as owner_name')
      .select(db.raw('(select count(*) from watch_group_members m where m.group_id = g.id) as members_count'))
      .select(db.raw('(select count(*) from rooms r where r.group_id = g.id) as rooms_count'))
      .select(db.raw('(select count(*) from favorites f where f.group_id = g.id) as favorites_count'))
      .orderBy('g.id', 'desc')
    if (q) query.where((w) => w.whereILike('g.name', `%${q}%`).orWhereILike('o.email', `%${q}%`))
    const groups = await query.paginate(page, PER_PAGE)
    groups.baseUrl('/admin/groups').queryString(q ? { q } : {})
    return view.render('admin/groups/index', { groups, q })
  }

  async show({ params, view, response }: HttpContext) {
    const group = await Group.find(params.id)
    if (!group) return response.redirect('/admin/groups')
    const members = await db
      .from('watch_group_members as m')
      .join('users as u', 'u.id', 'm.user_id')
      .where('m.group_id', group.id)
      .select('u.id', 'u.email', 'u.full_name', 'm.role', 'm.joined_at')
      .orderByRaw("case when m.role = 'owner' then 0 else 1 end")
    const rooms = await Room.query().where('group_id', group.id).orderBy('id', 'desc')
    const owner = group.ownerId ? await User.find(group.ownerId) : null
    return view.render('admin/groups/show', { group, members, rooms, owner })
  }

  async rename({ params, request, response, session }: HttpContext) {
    const group = await Group.findOrFail(params.id)
    const name = String(request.input('name', '')).trim().slice(0, 60)
    if (!name) {
      session.flash('error', 'Name is required.')
      return response.redirect().back()
    }
    group.name = name
    await group.save()
    session.flash('success', 'Group renamed.')
    return response.redirect().back()
  }

  /** Pick a new owner by email. The old owner stays as a member. */
  async changeOwner({ params, request, response, session }: HttpContext) {
    const group = await Group.findOrFail(params.id)
    const email = String(request.input('email', '')).trim().toLowerCase()
    const user = await User.query().whereRaw('lower(email) = ?', [email]).first()
    if (!user) {
      session.flash('error', 'No user with that email.')
      return response.redirect().back()
    }
    await db.transaction(async (trx) => {
      await trx.from('watch_group_members').where({ group_id: group.id, role: 'owner' }).update({ role: 'member' })
      const existing = await trx.from('watch_group_members').where({ group_id: group.id, user_id: user.id }).first()
      if (existing) {
        await trx.from('watch_group_members').where({ group_id: group.id, user_id: user.id }).update({ role: 'owner' })
      } else {
        const m = new GroupMember()
        m.useTransaction(trx)
        m.fill({ groupId: group.id, userId: user.id, role: 'owner' })
        await m.save()
      }
      group.useTransaction(trx)
      group.ownerId = user.id
      await group.save()
    })
    await forgetGroup(group.id)
    forgetUser(user.id)
    session.flash('success', `${user.email} now owns "${group.name}".`)
    return response.redirect().back()
  }

  async removeMember({ params, response, session }: HttpContext) {
    const group = await Group.findOrFail(params.id)
    const userId = Number(params.userId)
    if (group.ownerId === userId) {
      session.flash('error', 'Change the owner first.')
      return response.redirect().back()
    }
    await GroupMember.query().where({ group_id: group.id, user_id: userId }).delete()
    forgetUser(userId)
    await kickUserFromGroup(userId, group.id)
    session.flash('success', 'Member removed.')
    return response.redirect().back()
  }

  async resetInvite({ params, response, session }: HttpContext) {
    const group = await Group.findOrFail(params.id)
    group.inviteCode = newInviteCode()
    await group.save()
    session.flash('success', 'New invite link created; the old one no longer works.')
    return response.redirect().back()
  }

  async disableInvite({ params, response, session }: HttpContext) {
    const group = await Group.findOrFail(params.id)
    group.inviteCode = null
    await group.save()
    session.flash('success', 'Invite link turned off.')
    return response.redirect().back()
  }

  async destroy({ params, response, session }: HttpContext) {
    const group = await Group.findOrFail(params.id)
    const rooms = await Room.query().where('group_id', group.id).count('* as total').first()
    if (Number(rooms?.$extras.total ?? 0) > 0) {
      session.flash('error', 'This group still has rooms. Move or delete them first.')
      return response.redirect().back()
    }
    await forgetGroup(group.id)
    await db.transaction(async (trx) => {
      await trx.from('favorites').where('group_id', group.id).delete()
      await trx.from('watch_group_members').where('group_id', group.id).delete()
      group.useTransaction(trx)
      await group.delete()
    })
    session.flash('success', `Group "${group.name}" deleted.`)
    return response.redirect('/admin/groups')
  }
}
