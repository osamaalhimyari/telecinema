import { createHash, randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import Device from '#models/device'
import { getSetting } from '#services/app_settings'

/*
|--------------------------------------------------------------------------
| Device approval (Settings → Devices, Admin → Devices)
|--------------------------------------------------------------------------
|
| Off by default: nothing here runs. When on, every app API call, website
| page and room connection is checked against the device it comes from:
|
|   app      header `x-device-key` (the phone's own id; newer app versions),
|            else the older `x-device-id` the app always sent
|   website  the `tc_dev` cookie, set here the first time
|
| A real MAC address is not available to Android apps or browsers, so these
| ids stand in for it. A device is `approved`, `blocked`, or `new` (no
| decision yet): `new` follows the default — allowed, or pending until the
| admin approves it. The admin panel is never checked, so a pending browser
| can still approve itself.
*/

export type DeviceState = 'approved' | 'pending' | 'blocked'

export interface FoundDevice {
  key: string
  /** The key an older app version used for the same phone, if known. */
  legacyKey?: string
  kind: 'app' | 'web'
  name: string
}

export const DEVICE_COOKIE = 'tc_dev'
const ID_OK = /^[A-Za-z0-9._:-]{8,80}$/
const COOKIE_RE = /(?:^|;\s*)tc_dev=([a-f0-9]{32})(?:;|$)/
/** A decision made in the admin panel reaches the checks at once (the cache is cleared); this only bounds stale rows otherwise. */
const CACHE_MS = 30_000
/** "Last seen" is written at most this often per device, not on every request. */
const SEEN_EVERY_MS = 5 * 60_000
const CACHE_MAX = 5000

interface Cached {
  id: number
  status: string
  code: string
  userId: number | null
  savedAt: number
  at: number
}
const cache = new Map<string, Cached>()

export function deviceCode(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 6).toUpperCase()
}

export async function devicesOn(): Promise<boolean> {
  return (await getSetting<boolean>('devices', 'enabled')) === true
}

export async function pendingByDefault(): Promise<boolean> {
  return (await getSetting<boolean>('devices', 'pending_default')) === true
}

/** After a decision or a delete in the admin panel. */
export function forgetDevices(): void {
  cache.clear()
}

/** What a stored status means right now. */
export function stateOf(status: string, pendingDefault: boolean): DeviceState {
  if (status === 'blocked') return 'blocked'
  if (status === 'approved') return 'approved'
  return pendingDefault ? 'pending' : 'approved'
}

/** "Chrome · Windows" from a user agent. */
export function browserName(ua: string | undefined): string {
  const s = String(ua ?? '')
  const browser = /Edg\//.test(s)
    ? 'Edge'
    : /OPR\//.test(s)
      ? 'Opera'
      : /Firefox\//.test(s)
        ? 'Firefox'
        : /Chrome\//.test(s)
          ? 'Chrome'
          : /Safari\//.test(s)
            ? 'Safari'
            : 'Browser'
  const os = /Android/.test(s)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(s)
      ? 'iOS'
      : /Windows/.test(s)
        ? 'Windows'
        : /Mac OS X/.test(s)
          ? 'macOS'
          : /Linux/.test(s)
            ? 'Linux'
            : ''
  return os ? `${browser} · ${os}` : browser
}

function cleanName(raw: unknown, fallback: string): string {
  const s = String(raw ?? '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 80)
  return s || fallback
}

/** The website's device id from a raw `Cookie` header. */
export function cookieDevice(cookieHeader: unknown): string | null {
  const m = COOKIE_RE.exec(String(cookieHeader ?? ''))
  return m ? m[1] : null
}

/** The device an HTTP request comes from, or null when it carries no id yet. */
export function requestDevice(ctx: HttpContext): FoundDevice | null {
  const req = ctx.request
  const oldId = String(req.header('x-device-id') ?? '')
  const oldKey = ID_OK.test(oldId) && !oldId.startsWith('web-') ? `app:${oldId}` : undefined
  const hw = String(req.header('x-device-key') ?? '')
  if (ID_OK.test(hw)) {
    return { key: `app:${hw}`, legacyKey: oldKey, kind: 'app', name: cleanName(req.header('x-device-name'), 'App') }
  }
  const cookie = cookieDevice(req.header('cookie'))
  if (cookie) return { key: `web:${cookie}`, kind: 'web', name: browserName(req.header('user-agent')) }
  if (oldKey) return { key: oldKey, kind: 'app', name: cleanName(req.header('x-device-name'), 'App (older version)') }
  return null
}

async function findRow(found: FoundDevice): Promise<Device | null> {
  const row = await Device.findBy('deviceKey', found.key)
  if (row || !found.legacyKey) return row
  // The same phone after an app update: keep its row (and the decision on it).
  const old = await Device.findBy('deviceKey', found.legacyKey)
  if (!old) return null
  old.deviceKey = found.key
  old.name = found.name
  await old.save().catch(() => {})
  cache.delete(found.legacyKey)
  return old
}

/**
 * The state of a device, creating its row the first time it is seen and
 * noting when (and by which account) it was last used.
 */
export async function checkDevice(
  found: FoundDevice,
  seen: { userId?: number | null; ip?: string | null }
): Promise<{ state: DeviceState; code: string }> {
  const now = Date.now()
  let c = cache.get(found.key)
  if (!c || now - c.at > CACHE_MS) {
    let row = await findRow(found)
    if (!row) {
      try {
        row = await Device.create({
          deviceKey: found.key,
          code: deviceCode(found.key),
          kind: found.kind,
          name: found.name,
          status: 'new',
          userId: seen.userId ?? null,
          lastIp: seen.ip ?? null,
          lastSeenAt: DateTime.now(),
        })
      } catch {
        // Two first requests at once: the other one created it.
        row = await Device.findBy('deviceKey', found.key)
      }
    }
    if (!row) return { state: stateOf('new', await pendingByDefault()), code: deviceCode(found.key) }
    if (cache.size > CACHE_MAX) cache.clear()
    c = { id: row.id, status: row.status, code: row.code, userId: row.userId, savedAt: row.lastSeenAt?.toMillis() ?? 0, at: now }
    cache.set(found.key, c)
  }
  const userChanged = !!seen.userId && seen.userId !== c.userId
  if (now - c.savedAt > SEEN_EVERY_MS || userChanged) {
    c.savedAt = now
    if (seen.userId) c.userId = seen.userId
    const id = c.id
    void Device.find(id)
      .then((row) => {
        if (!row) return
        row.lastSeenAt = DateTime.now()
        if (seen.ip) row.lastIp = seen.ip
        if (seen.userId) row.userId = seen.userId
        row.name = found.name
        return row.save()
      })
      .catch(() => {})
  }
  return { state: stateOf(c.status, await pendingByDefault()), code: c.code }
}

/** The state of a device without creating or touching its row (the app's "Check again"). */
export async function peekDevice(found: FoundDevice): Promise<{ state: DeviceState; code: string }> {
  const row = (await Device.findBy('deviceKey', found.key)) ?? (found.legacyKey ? await Device.findBy('deviceKey', found.legacyKey) : null)
  return { state: stateOf(row?.status ?? 'new', await pendingByDefault()), code: row?.code ?? deviceCode(found.key) }
}

/**
 * The check for an HTTP request, after sign-in was checked. True: go on.
 * False: the answer was already sent (a "waiting for approval" page, or
 * 403 JSON `device_pending` / `device_blocked` with the device's code).
 */
export async function deviceGate(ctx: HttpContext, opts: { page: boolean; userId?: number | null }): Promise<boolean> {
  if (!(await devicesOn())) return true
  let found = requestDevice(ctx)
  if (!found) {
    const isBrowser = opts.page || !!ctx.request.header('cookie')
    if (!isBrowser) {
      // No id at all (not our app, not a browser): only "allow all" lets it in.
      if (!(await pendingByDefault())) return true
      ctx.response.status(403).json({ success: false, message: 'device_pending', data: { code: null } })
      return false
    }
    const id = randomBytes(16).toString('hex')
    ctx.response.plainCookie(DEVICE_COOKIE, id, { encode: false, httpOnly: true, maxAge: '5y', sameSite: 'lax', path: '/' })
    found = { key: `web:${id}`, kind: 'web', name: browserName(ctx.request.header('user-agent')) }
  }
  const result = await checkDevice(found, { userId: opts.userId ?? null, ip: ctx.request.ip() })
  if (result.state === 'approved') return true
  if (opts.page) {
    ctx.response.status(403).send(await ctx.view.render('pages/device_wait', { deviceState: result.state, code: result.code }))
  } else {
    ctx.response
      .status(403)
      .json({ success: false, message: result.state === 'blocked' ? 'device_blocked' : 'device_pending', data: { code: result.code } })
  }
  return false
}

/**
 * The check for a room connection. The app passes `auth.deviceKey`; the
 * website's cookie rides on the handshake. A connection with no id (an older
 * app version) passes under "allow all", and under "pending" only when its
 * signed-in account already has an approved device.
 */
export async function socketDeviceGate(
  handshake: { auth?: Record<string, unknown>; headers: Record<string, unknown>; address?: string },
  userId: number | null
): Promise<{ ok: true; key: string | null } | { ok: false; error: 'device_pending' | 'device_blocked' }> {
  if (!(await devicesOn())) return { ok: true, key: null }
  const auth = handshake.auth ?? {}
  const hw = String(auth.deviceKey ?? '')
  const oldId = String(auth.deviceId ?? '')
  let found: FoundDevice | null = null
  if (ID_OK.test(hw)) {
    found = { key: `app:${hw}`, legacyKey: ID_OK.test(oldId) ? `app:${oldId}` : undefined, kind: 'app', name: cleanName(auth.deviceName, 'App') }
  } else {
    const cookie = cookieDevice(handshake.headers.cookie)
    if (cookie) found = { key: `web:${cookie}`, kind: 'web', name: browserName(String(handshake.headers['user-agent'] ?? '')) }
  }
  if (!found) {
    if (!(await pendingByDefault())) return { ok: true, key: null }
    if (userId) {
      const approved = await Device.query().where('user_id', userId).where('status', 'approved').first()
      if (approved) return { ok: true, key: null }
    }
    return { ok: false, error: 'device_pending' }
  }
  const result = await checkDevice(found, { userId, ip: handshake.address ?? null })
  if (result.state === 'approved') return { ok: true, key: found.key }
  return { ok: false, error: result.state === 'blocked' ? 'device_blocked' : 'device_pending' }
}
