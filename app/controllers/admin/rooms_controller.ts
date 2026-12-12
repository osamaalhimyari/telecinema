import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import Room from '#models/room'
import Group from '#models/group'
import { removeRoom } from '#services/room_remover'
import { getViewerCount, roomMoved } from '#start/socket'

const PER_PAGE = 25
const TYPES = ['upload', 'download', 'torrent', 'youtube', 'local', 'tv', 'external', 'empty', 'stream']

/** Admin → Rooms: list, move to another group, remove password, delete. */
export default class AdminRoomsController {
  async index({ request, view }: HttpContext) {
    const q = String(request.input('q', '')).trim()
    const groupId = Number(request.input('group', 0)) || 0
    const type = String(request.input('type', ''))
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const query = db
      .from('rooms as r')
      .leftJoin('watch_groups as g', 'g.id', 'r.group_id')
      .leftJoin('users as o', 'o.id', 'g.owner_id')
      .leftJoin('users as c', 'c.id', 'r.created_by')
      .select('r.id', 'r.name', 'r.slug', 'r.room_type', 'r.password_hash', 'r.created_at', 'r.group_id')
      .select('g.name as group_name', 'g.is_legacy', 'o.email as owner_email', 'c.email as creator_email')
      .orderBy('r.id', 'desc')
    if (q) query.where((w) => w.whereILike('r.name', `%${q}%`).orWhereILike('r.slug', `%${q}%`))
    if (groupId) query.where('r.group_id', groupId)
    if (type) query.where('r.room_type', type)
    const rooms = await query.paginate(page, PER_PAGE)
    const qs: Record<string, string | number> = {}
    if (q) qs.q = q
    if (groupId) qs.group = groupId
    if (type) qs.type = type
    rooms.baseUrl('/admin/rooms').queryString(qs)
    const rows = rooms.all().map((r: any) => ({ ...r, watching: getViewerCount(r.slug) }))
    const groups = await db
      .from('watch_groups as g')
      .leftJoin('users as o', 'o.id', 'g.owner_id')
      .select('g.id', 'g.name', 'g.is_legacy', 'o.email as owner_email')
      .orderBy('g.name')
    return view.render('admin/rooms/index', { rooms, rows, groups, q, groupId, type, types: TYPES })
  }

  async move({ params, request, response, session }: HttpContext) {
    const room = await Room.findOrFail(params.id)
    const target = await Group.find(Number(request.input('groupId')))
    if (!target) {
      session.flash('error', 'Choose a group.')
      return response.redirect().back()
    }
    if (room.groupId === target.id) return response.redirect().back()
    const from = room.groupId
    room.groupId = target.id
    await room.save()
    await roomMoved(room.slug, from, target.id)
    session.flash('success', `"${room.name}" moved to "${target.name}".`)
    return response.redirect().back()
  }

  async removePassword({ params, response, session }: HttpContext) {
    const room = await Room.findOrFail(params.id)
    room.passwordHash = null
    await room.save()
    session.flash('success', `Password removed from "${room.name}".`)
    return response.redirect().back()
  }

  async destroy({ params, response, session }: HttpContext) {
    const room = await Room.findOrFail(params.id)
    await removeRoom(room)
    session.flash('success', `"${room.name}" and its files were deleted.`)
    return response.redirect().back()
  }
}
