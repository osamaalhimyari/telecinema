/*
|--------------------------------------------------------------------------
| Media helpers — the small servers that pass cameras and live voice
|--------------------------------------------------------------------------
|
| A media helper (`helpers/media/server.mjs`) relays a room's cameras and
| live voice between its members, so those bytes do not go through this
| server. Orders to it are signed like a storage helper's
| (`#services/storage_helpers` → helperRequest). A member connects to it with
| a short-lived ticket signed here.
|
| A room is never tied to one helper: each time a room starts using media,
| the least busy helper at that moment is picked (`pickMediaHelper`), and the
| room lets it go when its cameras and microphones stop (`start/socket.ts`).
|
*/

import { createHmac } from 'node:crypto'
import { DateTime } from 'luxon'
import MediaHelper from '#models/media_helper'
import { helperKey, helperRequest } from '#services/storage_helpers'

/** How long a helper may take to say how busy it is, when a room is waiting for the answer. */
const PICK_TIMEOUT_MS = 2500
/** How long a ticket is good for connecting; the connection itself stays open after it. */
const TICKET_TTL_SEC = 120
/** The switched-on helpers are read from the database at most this often. */
const LIST_CACHE_MS = 15_000

export interface MediaStatus {
  kind: string
  version: string
  rooms: number
  connections: number
  bytesPerSec: number
  traffic?: { month: string; inMonth: number; outMonth: number; inTotal: number; outTotal: number }
  days?: { day: string; in: number; out: number }[]
}

/** Asks a media helper how busy it is and stores the answer (or the error) on its row. */
export async function refreshMediaHelper(helper: MediaHelper, timeoutMs = 15_000): Promise<MediaStatus | null> {
  try {
    const status = await helperRequest<MediaStatus>(helper, 'GET', '/status', undefined, timeoutMs)
    if (status?.kind !== 'media') throw new Error('helper_wrong_kind')
    const t = status.traffic
    helper.merge({
      version: String(status.version ?? '').slice(0, 20) || null,
      roomsCount: Number(status.rooms) || 0,
      connectionsCount: Number(status.connections) || 0,
      bytesPerSec: Number(status.bytesPerSec) || 0,
      trafficMonth: t?.month ?? null,
      inMonthBytes: t?.inMonth ?? null,
      outMonthBytes: t?.outMonth ?? null,
      inTotalBytes: t?.inTotal ?? null,
      outTotalBytes: t?.outTotal ?? null,
      trafficDays: Array.isArray(status.days) ? JSON.stringify(status.days.slice(-90)) : null,
      lastError: null,
      lastSeenAt: DateTime.now(),
    })
    await helper.save()
    return status
  } catch (error) {
    helper.lastError = error instanceof Error ? error.message.slice(0, 250) : 'helper_error'
    await helper.save().catch(() => {})
    return null
  }
}

let listCache: { at: number; helpers: MediaHelper[] } | null = null

/** Forget the cached list (after the admin adds, edits or removes a helper). */
export function forgetMediaHelpers(): void {
  listCache = null
}

async function enabledHelpers(): Promise<MediaHelper[]> {
  if (listCache && Date.now() - listCache.at < LIST_CACHE_MS) return listCache.helpers
  const helpers = await MediaHelper.query().where('enabled', true)
  listCache = { at: Date.now(), helpers }
  return helpers
}

/** Whether any media helper is switched on. */
export async function mediaHelpersOn(): Promise<boolean> {
  return (await enabledHelpers()).length > 0
}

/**
 * The least busy switched-on media helper right now: lowest traffic per
 * second, then fewest connections. Helpers in [skip] (ones that just failed
 * for this room) are left out. `null` when none answers.
 */
export async function pickMediaHelper(skip: number[] = []): Promise<MediaHelper | null> {
  const helpers = (await enabledHelpers()).filter((h) => !skip.includes(h.id))
  if (helpers.length === 0) return null
  const live = await Promise.all(helpers.map(async (h) => ({ h, s: await refreshMediaHelper(h, PICK_TIMEOUT_MS) })))
  const usable = live
    .filter((x) => x.s)
    .sort((a, b) => a.s!.bytesPerSec - b.s!.bytesPerSec || a.s!.connections - b.s!.connections || a.h.id - b.h.id)
  return usable[0]?.h ?? null
}

/** A media helper by id, when it is still switched on. */
export async function mediaHelperById(id: number): Promise<MediaHelper | null> {
  return (await enabledHelpers()).find((h) => h.id === id) ?? null
}

/**
 * A member's ticket for one helper: `base64url(json).hmac("t\n" + base64url(json))`.
 * [id] is the member's socket id here, so the ids apps see for cameras and
 * talkers are the same with or without a helper.
 */
export function mediaTicket(
  helper: MediaHelper,
  member: { slug: string; id: string; name: string },
  cams: { enabled: boolean; max: number }
): string {
  const body = Buffer.from(
    JSON.stringify({ ...member, cams, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_SEC }),
    'utf8'
  ).toString('base64url')
  const sig = createHmac('sha256', helperKey(helper)).update(`t\n${body}`).digest('hex')
  return `${body}.${sig}`
}

/** Tells a helper to drop a room's connections (the room moved away). Never throws. */
export async function closeMediaRoom(helper: MediaHelper, slug: string): Promise<void> {
  try {
    await helperRequest(helper, 'POST', `/rooms/${encodeURIComponent(slug)}/close`, {}, PICK_TIMEOUT_MS)
  } catch {}
}

/** Human message for a media helper error code (shown in the admin). */
export function mediaErrorMessage(code: string): string {
  switch (code) {
    case 'helper_unreachable':
      return 'The media server could not be reached.'
    case 'helper_bad_key':
      return 'The media server refused the key.'
    case 'helper_wrong_kind':
      return 'That address is not a media server.'
    default:
      return 'The media server gave a wrong answer.'
  }
}
