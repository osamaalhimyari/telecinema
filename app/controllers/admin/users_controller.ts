import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import Group from '#models/group'
import Room from '#models/room'
import { forgetUser } from '#services/access'
import { disconnectUser } from '#start/socket'

const PER_PAGE = 25

/** Admin → Users: list, block / unblock, force logout, delete. */
export default class AdminUsersController {
  async index({ request, view }: HttpContext) {
    const q = String(request.input('q', '')).trim()
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const query = User.query()
      .select('users.*')
      .select(db.raw('(select count(*) from watch_group_members m where m.user_id = users.id) as groups_count'))
      .select(db.raw('(select count(*) from rooms r where r.created_by = users.id) as rooms_count'))
      .orderBy('id', 'desc')
    if (q) query.where((w) => w.whereILike('email', `%${q}%`).orWhereILike('full_name', `%${q}%`))
    const users = await query.paginate(page, PER_PAGE)
    users.baseUrl('/admin/users').queryString(q ? { q } : {})
    return view.render('admin/users/index', { users, q })
  }

  async show({ params, view, response }: HttpContext) {
    const user = await User.find(params.id)
    if (!user) return response.redirect('/admin/users')
    const groups = await db
      .from('watch_group_members as m')
      .join('watch_groups as g', 'g.id', 'm.group_id')
      .where('m.user_id', user.id)
      .select('g.id', 'g.name', 'g.is_legacy', 'm.role')
      .orderBy('g.name')
    const rooms = await Room.query().where('created_by', user.id).orderBy('id', 'desc')
    return view.render('admin/users/show', { u: user, groups, rooms })
  }

  async block({ params, response, session }: HttpContext) {
    const user = await User.findOrFail(params.id)
    user.isBlocked = true
    await user.save()
    await this.signOut(user)
    session.flash('success', `${user.email} is blocked and signed out.`)
    return response.redirect().back()
  }

  async unblock({ params, response, session }: HttpContext) {
    const user = await User.findOrFail(params.id)
    user.isBlocked = false
    await user.save()
    session.flash('success', `${user.email} is unblocked.`)
    return response.redirect().back()
  }

  async logout({ params, response, session }: HttpContext) {
    const user = await User.findOrFail(params.id)
    await this.signOut(user)
    session.flash('success', `${user.email} was signed out of every device.`)
    return response.redirect().back()
  }

  async destroy({ params, response, session }: HttpContext) {
    const user = await User.findOrFail(params.id)
    const owned = await Group.query().where('owner_id', user.id).count('* as total').first()
    if (Number(owned?.$extras.total ?? 0) > 0) {
      session.flash('error', 'This user owns groups. Change their owner or delete those groups first.')
      return response.redirect().back()
    }
    await this.signOut(user)
    await db.transaction(async (trx) => {
      await trx.from('watch_group_members').where('user_id', user.id).delete()
      await trx.from('rooms').where('created_by', user.id).update({ created_by: null })
      await trx.from('favorites').where('user_id', user.id).update({ user_id: null })
      user.useTransaction(trx)
      await user.delete()
    })
    forgetUser(user.id)
    session.flash('success', `${user.email} was deleted.`)
    return response.redirect('/admin/users')
  }

  /** Deletes every access token, ends website sessions and drops live sockets. */
  private async signOut(user: User) {
    await db.from('auth_access_tokens').where('tokenable_id', user.id).delete()
    // Website sessions that signed in before now are ended on their next request.
    user.signedOutAt = DateTime.now()
    await user.save()
    disconnectUser(user.id)
  }
}
