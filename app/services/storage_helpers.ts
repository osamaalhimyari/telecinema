/*
|--------------------------------------------------------------------------
| Storage helpers — client for the small servers that keep room videos
|--------------------------------------------------------------------------
|
| A helper (the storage helper, its own repo: server.mjs) only obeys orders signed with its
| key: HMAC-SHA256 over `METHOD\nPATH\nTIMESTAMP\nsha256(body)`, sent in the
| `x-helper-ts` / `x-helper-sig` headers. Viewers get a short-lived link signed
| over `v\nNAME\nEXPIRY`, so the video bytes never pass through this server.
|
*/

import { createHash, createHmac } from 'node:crypto'
import { DateTime } from 'luxon'
import encryption from '@adonisjs/core/services/encryption'
import StorageHelper from '#models/storage_helper'

/** How long one order may take before it is given up. */
const ORDER_TIMEOUT_MS = 15_000
/** How long a viewer's video link stays valid. A playing video is not cut when it passes. */
export const VIEW_LINK_TTL_SEC = 6 * 60 * 60

export class HelperError extends Error {
  constructor(
    message: string,
    public status = 0
  ) {
    super(message)
  }
}

export function encryptHelperKey(key: string): string {
  return encryption.encrypt(key)
}

/** What signing an order needs; a storage helper and a media helper both have it. */
export interface HelperAddress {
  url: string
  secret: string
}

export function helperKey(helper: HelperAddress): string {
  return encryption.decrypt<string>(helper.secret) ?? ''
}

/** Normalises an address typed in the admin: https/http only, no path, no trailing slash. */
export function normalizeHelperUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return `${url.protocol}//${url.host}`
  } catch {
    return null
  }
}

/** Sends one signed order and returns the parsed JSON answer. */
export async function helperRequest<T = any>(
  helper: HelperAddress,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  timeoutMs = ORDER_TIMEOUT_MS
): Promise<T> {
  const raw = body === undefined ? '' : JSON.stringify(body)
  const ts = Date.now()
  const bodyHash = createHash('sha256').update(raw).digest('hex')
  const sig = createHmac('sha256', helperKey(helper))
    .update(`${method}\n${path}\n${ts}\n${bodyHash}`)
    .digest('hex')

  let res: Response
  try {
    res = await fetch(helper.url + path, {
      method,
      body: raw || undefined,
      headers: {
        'content-type': 'application/json',
        'x-helper-ts': String(ts),
        'x-helper-sig': sig,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new HelperError('helper_unreachable')
  }
  let data: any = null
  try {
    data = await res.json()
  } catch {
    throw new HelperError(res.status === 401 ? 'helper_bad_key' : 'helper_bad_answer', res.status)
  }
  if (!res.ok) {
    throw new HelperError(res.status === 401 ? 'helper_bad_key' : String(data?.error ?? 'helper_error'), res.status)
  }
  return data as T
}

export interface HelperStatus {
  version: string
  maxBytes: number
  usedBytes: number
  freeBytes: number
  files: number
  running: number
  /** Bytes sent to viewers each second, right now (helper v1.3.0+). */
  bytesPerSec?: number
  traffic?: {
    month: string
    servedMonth: number
    downloadedMonth: number
    servedTotal: number
    downloadedTotal: number
  }
  /** Traffic per day (helper v1.2.0+), oldest first. */
  days?: { day: string; served: number; downloaded: number }[]
}

/** Asks a helper for its space and stores the answer (or the error) on its row. */
export async function refreshHelper(
  helper: StorageHelper,
  timeoutMs = ORDER_TIMEOUT_MS
): Promise<HelperStatus | null> {
  try {
    const status = await helperRequest<HelperStatus>(helper, 'GET', '/status', undefined, timeoutMs)
    const t = status.traffic
    helper.merge({
      maxBytes: status.maxBytes,
      usedBytes: status.usedBytes,
      freeBytes: status.freeBytes,
      filesCount: status.files,
      version: String(status.version ?? '').slice(0, 20) || null,
      trafficMonth: t?.month ?? null,
      servedMonthBytes: t?.servedMonth ?? null,
      downloadedMonthBytes: t?.downloadedMonth ?? null,
      servedTotalBytes: t?.servedTotal ?? null,
      downloadedTotalBytes: t?.downloadedTotal ?? null,
      trafficDays: Array.isArray(status.days) ? JSON.stringify(status.days.slice(-90)) : null,
      // Helpers before v1.3.0 do not say how fast they send: null, shown as "—".
      bytesPerSec: typeof status.bytesPerSec === 'number' ? Math.max(0, Math.round(status.bytesPerSec)) : null,
      runningCount: typeof status.running === 'number' ? Math.max(0, Math.round(status.running)) : null,
      lastError: null,
      lastSeenAt: DateTime.now(),
    })
    await helper.save()
    return status
  } catch (error) {
    helper.lastError = error instanceof Error ? error.message.slice(0, 250) : 'helper_error'
    await helper.save()
    return null
  }
}

/** Whether any helper is switched on (the "Save to" choice is offered then). */
export async function helpersAvailable(): Promise<boolean> {
  return !!(await StorageHelper.query().where('enabled', true).first())
}

/**
 * The switched-on helper with the most free space, asked fresh. With
 * [neededBytes] known, a helper must have at least that much free.
 */
export async function pickHelper(neededBytes: number | null = null): Promise<StorageHelper> {
  const helpers = await StorageHelper.query().where('enabled', true)
  if (helpers.length === 0) throw new HelperError('storage_unavailable')
  const live = await Promise.all(helpers.map(async (h) => ({ h, s: await refreshHelper(h) })))
  const usable = live
    .filter((x) => x.s && x.s.freeBytes > 0 && (neededBytes === null || x.s.freeBytes >= neededBytes))
    .sort((a, b) => b.s!.freeBytes - a.s!.freeBytes)
  if (usable.length === 0) {
    throw new HelperError(live.some((x) => x.s) ? 'helper_full' : 'helper_unreachable')
  }
  return usable[0].h
}

/** A viewer's short-lived link to one stored file. */
export function signedViewUrl(helper: StorageHelper, name: string, ttlSec = VIEW_LINK_TTL_SEC): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec
  const sig = createHmac('sha256', helperKey(helper)).update(`v\n${name}\n${exp}`).digest('hex')
  return `${helper.url}/v/${encodeURIComponent(name)}?exp=${exp}&sig=${sig}`
}

/** Human message for a helper error code (shown in the transfers list and the admin). */
export function helperErrorMessage(code: string): string {
  switch (code) {
    case 'storage_unavailable':
      return 'No storage server is available right now.'
    case 'helper_full':
      return 'The storage server is full.'
    case 'helper_unreachable':
      return 'The storage server could not be reached.'
    case 'helper_bad_key':
      return 'The storage server refused the key.'
    case 'file_too_large':
      return 'That video is larger than the size limit.'
    case 'link_not_video':
      return 'That link does not point to a supported video file.'
    case 'link_private_address':
      return 'That link points to a private or unreachable address.'
    case 'link_host_not_found':
      return 'The host in that link could not be found.'
    case 'link_invalid':
      return 'That does not look like a valid link.'
    case 'link_too_many_redirects':
      return 'That link redirects too many times.'
    default: {
      const http = /^link_http_(\d+)$/.exec(code)
      if (http) return `The link could not be reached (HTTP ${http[1]}).`
      return 'The video could not be downloaded.'
    }
  }
}

