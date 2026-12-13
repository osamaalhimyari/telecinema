import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import Group from '#models/group'
import GroupMember from '#models/group_member'
import Room from '#models/room'
import DeviceToken from '#models/device_token'
import { publicBaseUrl } from '#services/access'
import { pushStatus, sendToUsers } from '#services/push'
import { PUSH_IMAGE_NAME, isDataImage, pushImagePath, saveDataImage } from '#services/push_images'

const TITLE_MAX = 80
const BODY_MAX = 300

/**
 * Admin → Send notification. Sends one push (same text for every language)
 * to everyone, to one group's members, or to one user. Optionally opens a
 * room when pressed, and shows an image.
 */
export default class AdminNotificationsController {
  async create({ view }: HttpContext) {
    const [groups, users, rooms] = await Promise.all([
      Group.query().orderBy('name').select('id', 'name'),
      User.query().where('is_blocked', false).orderBy('full_name').orderBy('email'),
      Room.query().orderBy('created_at', 'desc').limit(300).select('id', 'slug', 'name'),
    ])
    const devices = await DeviceToken.query().count('* as total').first()
    return view.render('admin/notifications/create', {
      status: await pushStatus(),
      deviceCount: Number(devices?.$extras.total ?? 0),
      groups,
      users: users.map((u) => ({ id: u.id, label: `${u.displayName} — ${u.email}` })),
      rooms,
      titleMax: TITLE_MAX,
      bodyMax: BODY_MAX,
    })
  }

  async store({ request, response, session }: HttpContext) {
    /** Back to the form, keeping what was typed. */
    const back = () => {
      // A pasted picture is far too big to keep in the session.
      if (isDataImage(String(request.input('image') ?? ''))) session.flashExcept(['image'])
      else session.flashAll()
      return response.redirect('/admin/notifications')
    }
    const title = String(request.input('title') ?? '').trim()
    const body = String(request.input('body') ?? '').trim()
    const audience = String(request.input('audience') ?? 'all')
    let image = String(request.input('image') ?? '').trim()
    const roomSlug = String(request.input('room') ?? '').trim()

    if (!title || title.length > TITLE_MAX) {
      session.flash('error', `Title is required (up to ${TITLE_MAX} characters).`)
      return back()
    }
    if (body.length > BODY_MAX) {
      session.flash('error', `Message is limited to ${BODY_MAX} characters.`)
      return back()
    }
    if (image && !isDataImage(image) && !/^https:\/\/\S+$/i.test(image)) {
      session.flash('error', 'Image must be an https:// link or a pasted picture (data:image/…).')
      return back()
    }

    let userIds: number[] = []
    let audienceLabel = 'everyone'
    if (audience === 'group') {
      const group = await Group.find(Number(request.input('group_id')))
      if (!group) {
        session.flash('error', 'Choose a group.')
        return back()
      }
      const members = await GroupMember.query().where('group_id', group.id).select('user_id')
      userIds = members.map((m) => m.userId)
      audienceLabel = `group “${group.name}”`
    } else if (audience === 'user') {
      const user = await User.find(Number(request.input('user_id')))
      if (!user) {
        session.flash('error', 'Choose a user.')
        return back()
      }
      userIds = [user.id]
      audienceLabel = user.displayName
    } else {
      const users = await User.query().where('is_blocked', false).select('id')
      userIds = users.map((u) => u.id)
    }

    let room: Room | null = null
    if (roomSlug) {
      room = await Room.findBy('slug', roomSlug)
      if (!room) {
        session.flash('error', 'That room no longer exists.')
        return back()
      }
    }

    // A pasted picture is saved on the server and sent as its link.
    if (isDataImage(image)) {
      try {
        image = await saveDataImage(image)
      } catch (error) {
        session.flash('error', error instanceof Error ? error.message : 'That image could not be used.')
        return back()
      }
    }

    const result = await sendToUsers(
      userIds,
      () => ({ title, body }),
      {
        image: image || null,
        link: room ? `${publicBaseUrl()}/room/${encodeURIComponent(room.slug)}` : `${publicBaseUrl()}/`,
        data: room ? { type: 'room', slug: room.slug, groupId: String(room.groupId ?? '') } : { type: 'admin' },
      }
    )

    if (result.status === 'not_configured') {
      session.flash('error', 'Notifications are not configured. Add the Firebase service account in Settings → Notifications.')
      return back()
    }
    if (result.status === 'disabled') {
      session.flash('error', 'Notifications are turned off in Settings → Notifications.')
      return back()
    }
    session.flash(
      'success',
      `Sent to ${audienceLabel}: ${result.sent} of ${result.devices} devices accepted it.` +
        (image ? ` Image: ${image}` : '')
    )
    return response.redirect('/admin/notifications')
  }

  /** GET /push-image/:file — a picture saved for a notification (public). */
  async image({ params, response }: HttpContext) {
    const name = String(params.file ?? '')
    if (!PUSH_IMAGE_NAME.test(name)) return response.notFound('Not found')
    response.header('cache-control', 'public, max-age=2592000, immutable')
    return response.download(pushImagePath(name))
  }
}
