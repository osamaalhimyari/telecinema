import { JWT } from 'google-auth-library'
import { DateTime } from 'luxon'
import Room from '#models/room'
import logger from '@adonisjs/core/services/logger'
import DeviceToken from '#models/device_token'
import Group from '#models/group'
import GroupMember from '#models/group_member'
import User from '#models/user'
import { getSetting } from '#services/app_settings'
import { publicBaseUrl } from '#services/access'
import { normalizeLang, translator } from '#services/i18n'
import { markInvited } from '#services/room_rsvp'

/**
 * Push notifications through Firebase Cloud Messaging (HTTP v1).
 *
 * Configured from the admin Settings page ("Notifications"): the Firebase
 * service-account key authorises sending; without it (or with the section
 * disabled) every send is a no-op, so the rest of the site never depends on it.
 *
 * Targets are the `device_tokens` rows of the recipients — a device with
 * notifications turned off has no row. Tokens Firebase reports as gone are
 * deleted. Each device gets the text in the language it registered with.
 */

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
/** Android notification channel created by the app (high importance = heads-up alert). */
const ANDROID_CHANNEL = 'rooms'
const SEND_CONCURRENCY = 20

export type PushStatus = 'ok' | 'disabled' | 'not_configured'

interface Sender {
  projectId: string
  client: JWT
}

let cached: { raw: string; sender: Sender } | null = null

/** The authorised FCM sender, or the reason there is none. */
async function resolveSender(): Promise<Sender | PushStatus> {
  if (!(await getSetting<boolean>('notifications', 'enabled'))) return 'disabled'
  const raw = String((await getSetting<string>('notifications', 'service_account')) ?? '').trim()
  if (!raw) return 'not_configured'
  if (cached?.raw === raw) return cached.sender
  try {
    const account = JSON.parse(raw) as { project_id?: string; client_email?: string; private_key?: string }
    if (!account.project_id || !account.client_email || !account.private_key) return 'not_configured'
    const sender: Sender = {
      projectId: account.project_id,
      client: new JWT({ email: account.client_email, key: account.private_key, scopes: [FCM_SCOPE] }),
    }
    cached = { raw, sender }
    return sender
  } catch {
    return 'not_configured'
  }
}

export async function pushStatus(): Promise<PushStatus> {
  const sender = await resolveSender()
  return typeof sender === 'string' ? sender : 'ok'
}

/** What the website needs to receive pushes (public Firebase web-app values). */
export async function webPushConfig() {
  const sender = await resolveSender()
  if (typeof sender === 'string') return null
  const apiKey = String((await getSetting<string>('notifications', 'web_api_key')) ?? '').trim()
  const appId = String((await getSetting<string>('notifications', 'web_app_id')) ?? '').trim()
  const messagingSenderId = String((await getSetting<string>('notifications', 'web_sender_id')) ?? '').trim()
  const vapidKey = String((await getSetting<string>('notifications', 'web_vapid_key')) ?? '').trim()
  if (!apiKey || !appId || !messagingSenderId || !vapidKey) return null
  return { apiKey, appId, messagingSenderId, vapidKey, projectId: sender.projectId }
}

export interface PushText {
  title: string
  body: string
}

export interface PushOptions {
  /** Absolute http(s) image shown in the notification (the room's poster). */
  image?: string | null
  /** Page opened when the notification is pressed. */
  link: string
  /** Extra string values delivered to the app. */
  data?: Record<string, string>
  /** An invite that can be answered from the notification: the button texts. */
  invite?: (lang: 'en' | 'ar') => InviteTexts
}

/** Texts the app draws an invite notification with (see `buildInvite`). */
export type InviteTexts = Record<'coming' | 'declined' | 'note' | 'noteHint' | 'saved' | 'failed', string>

export interface PushResult {
  status: PushStatus
  /** Devices the message was accepted for. */
  sent: number
  devices: number
}

/**
 * Sends one notification to every device of `userIds`. `text(lang)` builds
 * the title/body in a device's language.
 */
export async function sendToUsers(
  userIds: number[],
  text: (lang: 'en' | 'ar') => PushText,
  options: PushOptions
): Promise<PushResult> {
  const sender = await resolveSender()
  if (typeof sender === 'string') return { status: sender, sent: 0, devices: 0 }
  const ids = [...new Set(userIds)].filter((id) => Number.isInteger(id) && id > 0)
  if (!ids.length) return { status: 'ok', sent: 0, devices: 0 }
  const devices = await DeviceToken.query().whereIn('user_id', ids)
  if (!devices.length) return { status: 'ok', sent: 0, devices: 0 }

  let accessToken: string
  try {
    accessToken = String((await sender.client.getAccessToken()).token ?? '')
    if (!accessToken) throw new Error('empty access token')
  } catch (error) {
    logger.warn({ err: error }, '[push] could not authorise with Firebase')
    return { status: 'not_configured', sent: 0, devices: devices.length }
  }

  const url = `https://fcm.googleapis.com/v1/projects/${sender.projectId}/messages:send`
  const texts = { en: text('en'), ar: text('ar') }
  // The user's saved language wins over the language the device registered with.
  const userLang = new Map<number, string | null>()
  for (const u of await User.query().whereIn('id', ids).select('id', 'lang')) userLang.set(u.id, u.lang)
  let sent = 0
  const gone: number[] = []

  const sendOne = async (device: DeviceToken) => {
    const lang = normalizeLang(userLang.get(device.userId) || device.lang)
    const target = { token: device.token }
    const invite = options.invite?.(lang)
    const message =
      invite && device.actions
        ? buildInvite(target, texts[lang], options, invite)
        : buildMessage(target, texts[lang], options, invite)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(15000),
      })
      if (res.ok) {
        sent++
        return
      }
      const detail = await res.text()
      // The app was uninstalled / the browser dropped the subscription.
      if (res.status === 404 || /UNREGISTERED|registration-token-not-registered/i.test(detail)) gone.push(device.id)
      else logger.warn({ status: res.status, detail: detail.slice(0, 300) }, '[push] send failed')
    } catch (error) {
      logger.warn({ err: error }, '[push] send failed')
    }
  }

  for (let i = 0; i < devices.length; i += SEND_CONCURRENCY) {
    await Promise.all(devices.slice(i, i + SEND_CONCURRENCY).map(sendOne))
  }
  if (gone.length) await DeviceToken.query().whereIn('id', gone).delete()
  return { status: 'ok', sent, devices: devices.length }
}

/**
 * One FCM v1 message for a target (`{token}` or `{topic}`): title, body,
 * image (Android, iOS, web), the `rooms` channel, and the data the app reads.
 * With `invite`, browsers show the two answer buttons (public/push-sw.js).
 */
function buildMessage(
  target: { token: string } | { topic: string },
  text: PushText,
  options: PushOptions,
  invite?: InviteTexts
) {
  const image = options.image || undefined
  return {
    ...target,
    notification: { title: text.title, body: text.body, ...(image ? { image } : {}) },
    data: { ...options.data, link: options.link },
    android: {
      priority: 'HIGH',
      notification: { channel_id: ANDROID_CHANNEL, sound: 'default', ...(image ? { image } : {}) },
    },
    apns: {
      payload: { aps: { 'sound': 'default', 'mutable-content': 1 } },
      ...(image ? { fcm_options: { image } } : {}),
    },
    webpush: {
      headers: { Urgency: 'high' },
      notification: {
        icon: `${publicBaseUrl()}/icon.png`,
        ...(image ? { image } : {}),
        ...(invite
          ? {
              actions: [
                { action: 'coming', title: invite.coming },
                { action: 'declined', title: invite.declined },
              ],
            }
          : {}),
      },
      // Firebase rejects a web link that is not https (a local APP_URL).
      ...(/^https:\/\//i.test(options.link) ? { fcm_options: { link: options.link } } : {}),
    },
  }
}

/**
 * An invite for an app that draws it itself: data only, because Android gives
 * a notification shown by Firebase no buttons. The app adds the answer buttons
 * and the note field with the texts sent here.
 */
function buildInvite(target: { token: string }, text: PushText, options: PushOptions, invite: InviteTexts) {
  return {
    ...target,
    data: {
      ...options.data,
      ...invite,
      title: text.title,
      body: text.body,
      ...(options.image ? { image: options.image } : {}),
      link: options.link,
    },
    android: { priority: 'HIGH' },
  }
}

/** An authorised FCM session (project + short-lived OAuth token), or why not. */
export async function fcmSession(): Promise<{ projectId: string; accessToken: string } | PushStatus> {
  const sender = await resolveSender()
  if (typeof sender === 'string') return sender
  try {
    const accessToken = String((await sender.client.getAccessToken()).token ?? '')
    if (!accessToken) throw new Error('empty access token')
    return { projectId: sender.projectId, accessToken }
  } catch (error) {
    logger.warn({ err: error }, '[push] could not authorise with Firebase')
    return 'not_configured'
  }
}

/**
 * One message to an FCM topic: Firebase delivers it to every device
 * registered to the topic — one request, no loop over devices.
 */
export async function sendToTopic(
  session: { projectId: string; accessToken: string },
  topic: string,
  text: PushText,
  options: PushOptions
): Promise<boolean> {
  try {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${session.projectId}/messages:send`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${session.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: buildMessage({ topic }, text, options) }),
      signal: AbortSignal.timeout(15000),
    })
    if (res.ok) return true
    logger.warn({ status: res.status, detail: (await res.text()).slice(0, 300) }, '[push] topic send failed')
  } catch (error) {
    logger.warn({ err: error }, '[push] topic send failed')
  }
  return false
}

/**
 * Registers (`add`) or unregisters (`remove`) device tokens to a topic
 * through the Instance ID batch API (up to 1000 tokens a request). Returns
 * the tokens Firebase accepted; tokens it reports as gone count as removed.
 */
export async function topicRegistrations(
  session: { accessToken: string },
  op: 'add' | 'remove',
  topic: string,
  tokens: string[]
): Promise<string[]> {
  const done: string[] = []
  for (let i = 0; i < tokens.length; i += 1000) {
    const batch = tokens.slice(i, i + 1000)
    try {
      const res = await fetch(`https://iid.googleapis.com/iid/v1:${op === 'add' ? 'batchAdd' : 'batchRemove'}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.accessToken}`,
          'access_token_auth': 'true',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ to: `/topics/${topic}`, registration_tokens: batch }),
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) {
        logger.warn({ status: res.status, detail: (await res.text()).slice(0, 300) }, `[push] topic ${op} failed`)
        continue
      }
      const body = (await res.json().catch(() => ({}))) as { results?: Array<{ error?: string }> }
      batch.forEach((token, k) => {
        const error = body.results?.[k]?.error
        if (!error || (op === 'remove' && /NOT_FOUND|INVALID_ARGUMENT/i.test(error))) done.push(token)
      })
    } catch (error) {
      logger.warn({ err: error }, `[push] topic ${op} failed`)
    }
  }
  return done
}

/** A room's poster as a notification image: only real raster/http artwork. */
function roomImage(room: Room): string | null {
  const file = String(room.thumbnailFilename ?? '')
  if (/^https?:\/\//i.test(file)) return file
  // The built-in placeholders are SVG, which notifications can't show.
  if (!file || /\.svg$/i.test(file)) return null
  return `${publicBaseUrl()}/thumbnails/${encodeURIComponent(file)}`
}

function roomOptions(room: Room): PushOptions {
  return {
    image: roomImage(room),
    link: `${publicBaseUrl()}/room/${encodeURIComponent(room.slug)}`,
    data: { type: 'room', slug: room.slug, groupId: String(room.groupId ?? '') },
  }
}

/** Members of a group except `except`; group-wide sends skip muted members. */
async function memberIds(groupId: number, except: number | null, skipMuted = true): Promise<number[]> {
  const query = GroupMember.query().where('group_id', groupId).select('user_id', 'muted')
  if (skipMuted) query.where('muted', false)
  const members = await query
  return members.map((m) => m.userId).filter((id) => id !== except)
}

/**
 * A room was created in a group: tell the other members. Called from the Room
 * model's afterCreate hook, so every way of creating a room is covered.
 */
export async function notifyRoomCreated(room: Room): Promise<void> {
  try {
    if (!room.groupId || !room.isUserCreated) return
    if ((await pushStatus()) !== 'ok') return
    const [group, creator] = await Promise.all([
      Group.find(room.groupId),
      room.createdBy ? User.find(room.createdBy) : null,
    ])
    if (!group) return
    const recipients = await memberIds(group.id, room.createdBy ?? null)
    await sendToUsers(
      recipients,
      (lang) => {
        const t = translator(lang)
        return {
          title: room.name,
          body: creator
            ? t('push.roomCreatedBy', { user: creator.displayName, group: group.name })
            : t('push.roomCreated', { group: group.name }),
        }
      },
      roomOptions(room)
    )
  } catch (error) {
    logger.warn({ err: error }, '[push] room-created notification failed')
  }
}

/**
 * `sender` invites members of the room's group to come and watch: everyone
 * else (`userIds` null) or only the listed members. They are listed in the
 * room as waiting for an answer, also when no notification can be sent.
 */
export async function inviteToRoom(room: Room, sender: User, userIds: number[] | null): Promise<PushResult> {
  if (!room.groupId) return { status: 'ok', sent: 0, devices: 0 }
  // Inviting one person reaches them even if they muted the group.
  const members = await memberIds(room.groupId, sender.id, !userIds)
  const recipients = userIds ? members.filter((id) => userIds.includes(id)) : members
  await markInvited(room, recipients)
  const options = roomOptions(room)
  return sendToUsers(
    recipients,
    (lang) => ({
      title: room.name,
      body: translator(lang)('push.invite', { user: sender.displayName }),
    }),
    {
      ...options,
      data: { ...options.data, type: 'invite' },
      invite: (lang) => {
        const t = translator(lang)
        return {
          coming: t('room.rsvpComing'),
          declined: t('room.rsvpDeclined'),
          note: t('room.rsvpNote'),
          noteHint: t('room.rsvpNoteHint'),
          saved: t('push.answerSaved'),
          failed: t('push.answerFailed'),
        }
      },
    }
  )
}

/** DB format of a local time, as Lucid writes `rooms.starts_at`. */
const sqlTime = (t: DateTime) => t.toFormat('yyyy-MM-dd HH:mm:ss')

/**
 * Rooms whose scheduled time is within the reminder lead: tell their group
 * (muted members skipped). Each room is claimed first (`reminder_sent_at`), so
 * it is reminded once even with two processes or a restart. A time that passed
 * more than 30 minutes ago is not reminded at all.
 */
export async function sendDueReminders(): Promise<void> {
  if ((await pushStatus()) !== 'ok') return
  const lead = Number(await getSetting<number>('notifications', 'reminder_minutes')) || 10
  const now = DateTime.now()
  const due = await Room.query()
    .whereNull('reminder_sent_at')
    .whereNotNull('starts_at')
    .where('starts_at', '<=', sqlTime(now.plus({ minutes: lead })))
    .where('starts_at', '>=', sqlTime(now.minus({ minutes: 30 })))
    .limit(50)
  for (const room of due) {
    const claimed = await Room.query()
      .where('id', room.id)
      .whereNull('reminder_sent_at')
      .update({ reminder_sent_at: sqlTime(now) })
    if (!Number(Array.isArray(claimed) ? claimed[0] : claimed) || !room.groupId || !room.startsAt) continue
    const minutes = Math.max(0, Math.round(room.startsAt.diff(now, 'minutes').minutes))
    const recipients = await memberIds(room.groupId, null)
    await sendToUsers(
      recipients,
      (lang) => {
        const t = translator(lang)
        return {
          title: room.name,
          body: minutes > 0 ? t('push.startsIn', { minutes }) : t('push.startsNow'),
        }
      },
      roomOptions(room)
    )
  }
}
