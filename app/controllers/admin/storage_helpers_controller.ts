import { readdir, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import app from '@adonisjs/core/services/app'
import { getSetting } from '#services/app_settings'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import HelperFile from '#models/helper_file'
import StorageHelper from '#models/storage_helper'
import {
  encryptHelperKey,
  helperErrorMessage,
  helperRequest,
  normalizeHelperUrl,
  refreshHelper,
} from '#services/storage_helpers'
import { helperVersion, helperZip } from '#services/helper_zip'
import { buildTrafficChart, chartRange, daysFromJson, shortBytes } from '#services/traffic_chart'

const MIN_KEY_LENGTH = 32

/**
 * Admin → Storage servers. Each helper is another server (a separate hosting
 * account running the storage helper, its own repo) that keeps room videos on its own disk.
 */
export default class StorageHelpersController {
  async index({ view, request }: HttpContext) {
    const helpers = await StorageHelper.query().orderBy('id', 'asc')
    // Fresh numbers for the page; a helper that does not answer quickly keeps its last ones.
    await Promise.all(helpers.filter((h) => h.enabled).map((h) => refreshHelper(h, PAGE_TIMEOUT_MS)))
    const counts = await db.from('helper_files').select('helper_id').count('* as total').groupBy('helper_id')
    const rooms = new Map<number, number>(counts.map((c: any) => [Number(c.helper_id), Number(c.total)]))

    const rows = helpers.map((h) => ({
      id: h.id,
      name: h.name,
      url: h.url,
      enabled: h.enabled,
      ok: !h.lastError && !!h.lastSeenAt,
      error: h.lastError ? helperErrorMessage(h.lastError) : null,
      version: h.version,
      max: size(h.maxBytes),
      used: size(h.usedBytes),
      free: size(h.freeBytes),
      usedPct: h.maxBytes ? Math.min(100, Math.round(((h.usedBytes ?? 0) / h.maxBytes) * 100)) : 0,
      files: h.filesCount ?? 0,
      roomVideos: rooms.get(h.id) ?? 0,
      // Traffic is written like on the media servers page: KB, MB or GB.
      servedMonth: shortBytes(h.servedMonthBytes ?? 0),
      downloadedMonth: shortBytes(h.downloadedMonthBytes ?? 0),
      servedTotal: shortBytes(h.servedTotalBytes ?? 0),
      downloadedTotal: shortBytes(h.downloadedTotalBytes ?? 0),
      month: h.trafficMonth,
      // What it does now; a helper before v1.3.0 does not report it.
      now: h.bytesPerSec === null ? null : `${shortBytes(h.bytesPerSec)}/s`,
      running: h.runningCount,
      lastSeen: h.lastSeenAt ? h.lastSeenAt.toFormat('yyyy-LL-dd HH:mm') : null,
    }))

    const sum = (pick: (h: StorageHelper) => number | null, only = helpers) =>
      only.reduce((t, h) => t + (pick(h) ?? 0), 0)
    // Used space is real wherever the files are (last known numbers for a
    // helper that does not answer now); free space counts only helpers that
    // can take new downloads right now.
    const on = helpers.filter((h) => h.enabled && !h.lastError)
    const totals = {
      helpers: helpers.length,
      online: on.length,
      max: size(sum((h) => h.maxBytes)),
      used: size(sum((h) => h.usedBytes)),
      free: size(sum((h) => h.freeBytes, on)),
      files: sum((h) => h.filesCount),
      roomVideos: [...rooms.values()].reduce((t, n) => t + n, 0),
      servedMonth: shortBytes(sum((h) => h.servedMonthBytes)),
      downloadedMonth: shortBytes(sum((h) => h.downloadedMonthBytes)),
      servedTotal: shortBytes(sum((h) => h.servedTotalBytes)),
      downloadedTotal: shortBytes(sum((h) => h.downloadedTotalBytes)),
    }

    const local = await localStorage()
    const charts = {
      disk: [
        // A helper that does not answer keeps its last known size, drawn faded.
        ...helpers.map((h) =>
          diskBar(
            h.name,
            h.usedBytes ?? 0,
            on.includes(h) ? (h.freeBytes ?? 0) : Math.max(0, (h.maxBytes ?? 0) - (h.usedBytes ?? 0)),
            !on.includes(h)
          )
        ),
        diskBar('This server', local.usedBytes, local.freeBytes ?? 0, false),
      ],
    }
    // Traffic per day, for helpers that report it (v1.2.0+).
    const series = helpers
      .map((h) => ({ name: h.name, days: daysFromJson(h.trafficDays, 'served') }))
      .filter((s): s is { name: string; days: Map<string, number> } => s.days !== null)
    const old = helpers.filter((h) => h.enabled && !h.lastError && h.trafficDays === null).map((h) => h.name)
    return view.render('admin/storage/index', {
      helpers: rows,
      totals,
      local,
      charts,
      chart: buildTrafficChart(series, chartRange(request.input('days'))),
      chartTitle: 'Traffic per day (sent to viewers)',
      chartPath: '/admin/storage',
      chartNote: old.length
        ? `Not in the chart: ${old.join(', ')}. Update ${old.length === 1 ? 'that helper' : 'those helpers'} to the version offered here to see ${old.length === 1 ? 'it' : 'them'}.`
        : null,
      helperVersion: await helperVersion('storage'),
    })
  }

  /** The storage helper server as a zip, made from `helpers/storage` of this code. */
  async download({ response, session }: HttpContext) {
    try {
      const zip = await helperZip('storage')
      response.header('content-type', 'application/zip')
      response.header('content-disposition', `attachment; filename="${zip.name}"`)
      return response.send(zip.data)
    } catch {
      session.flash('error', 'The storage helper files are not on this server.')
      return response.redirect('/admin/storage')
    }
  }

  async store({ request, response, session }: HttpContext) {
    const name = String(request.input('name') ?? '').trim().slice(0, 80)
    const url = normalizeHelperUrl(String(request.input('url') ?? ''))
    const key = String(request.input('key') ?? '').trim()
    if (!name || !url) {
      session.flash('error', 'Enter a name and a valid address (https://…).')
      return response.redirect('/admin/storage')
    }
    if (key.length < MIN_KEY_LENGTH) {
      session.flash('error', `The key must be at least ${MIN_KEY_LENGTH} characters, the same as HELPER_KEY on the helper.`)
      return response.redirect('/admin/storage')
    }
    if (await StorageHelper.findBy('url', url)) {
      session.flash('error', 'A storage server with that address already exists.')
      return response.redirect('/admin/storage')
    }
    const helper = await StorageHelper.create({ name, url, secret: encryptHelperKey(key), enabled: true })
    const status = await refreshHelper(helper)
    if (status) {
      session.flash('success', `Added "${name}". It has ${gb(status.freeBytes)} free.`)
    } else {
      helper.enabled = false
      await helper.save()
      session.flash(
        'error',
        `Added "${name}" but it is switched off: ${helperErrorMessage(helper.lastError ?? '')} Fix it, then press Check.`
      )
    }
    return response.redirect('/admin/storage')
  }

  async update({ params, request, response, session }: HttpContext) {
    const helper = await StorageHelper.findOrFail(params.id)
    const name = String(request.input('name') ?? '').trim().slice(0, 80)
    const url = normalizeHelperUrl(String(request.input('url') ?? ''))
    const key = String(request.input('key') ?? '').trim()
    if (!name || !url) {
      session.flash('error', 'Enter a name and a valid address (https://…).')
      return response.redirect('/admin/storage')
    }
    if (key && key.length < MIN_KEY_LENGTH) {
      session.flash('error', `The key must be at least ${MIN_KEY_LENGTH} characters.`)
      return response.redirect('/admin/storage')
    }
    helper.merge({ name, url, enabled: request.input('enabled') === '1' })
    if (key) helper.secret = encryptHelperKey(key)
    await helper.save()
    session.flash('success', `Saved "${helper.name}".`)
    return response.redirect('/admin/storage')
  }

  /** Asks the helper for its space and compares its files with ours. */
  async check({ params, response, session }: HttpContext) {
    const helper = await StorageHelper.findOrFail(params.id)
    const status = await refreshHelper(helper)
    if (!status) {
      session.flash('error', `"${helper.name}": ${helperErrorMessage(helper.lastError ?? '')}`)
      return response.redirect('/admin/storage')
    }
    let note = ''
    try {
      const { files } = await helperRequest<{ files: { name: string }[] }>(helper, 'GET', '/files')
      const theirs = new Set(files.map((f) => f.name))
      const ours = (await HelperFile.query().where('helper_id', helper.id)).map((f) => f.filename)
      const missing = ours.filter((n) => !theirs.has(n)).length
      const extra = files.length - (ours.length - missing)
      if (missing) note += ` ${missing} room video(s) are missing on it.`
      if (extra > 0) note += ` ${extra} file(s) on it belong to no room.`
    } catch {}
    session.flash(
      'success',
      `"${helper.name}" is reachable: ${gb(status.freeBytes)} free of ${gb(status.maxBytes)}, ${status.files} file(s).${note}`
    )
    return response.redirect('/admin/storage')
  }

  async destroy({ params, response, session }: HttpContext) {
    const helper = await StorageHelper.findOrFail(params.id)
    const used = await HelperFile.query().where('helper_id', helper.id).first()
    if (used) {
      session.flash('error', `"${helper.name}" still keeps room videos. Switch it off and delete those videos first.`)
      return response.redirect('/admin/storage')
    }
    await helper.delete()
    session.flash('success', `Removed "${helper.name}".`)
    return response.redirect('/admin/storage')
  }
}

const PAGE_TIMEOUT_MS = 5000

/** Bytes as a short text: 512 MB, 3.4 GB. */
function size(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—'
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

/** Size and count of every file under a folder (and its subfolders). */
async function folderSize(dir: string): Promise<{ bytes: number; count: number }> {
  let bytes = 0
  let count = 0
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { bytes, count }
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const sub = await folderSize(path)
      bytes += sub.bytes
      count += sub.count
    } else if (entry.isFile()) {
      try {
        bytes += (await stat(path)).size
        count++
      } catch {}
    }
  }
  return { bytes, count }
}

/** The whole site folder is walked at most every 10 minutes (it holds node_modules). */
const SITE_CACHE_MS = 10 * 60 * 1000
let siteCache: { at: number; bytes: number } | null = null

async function siteBytes(): Promise<number> {
  if (siteCache && Date.now() - siteCache.at < SITE_CACHE_MS) return siteCache.bytes
  const { bytes } = await folderSize(app.makePath())
  siteCache = { at: Date.now(), bytes }
  return bytes
}

/**
 * This server. With "Disk size of this server" set, used = the whole site
 * folder (what a hosting plan counts) and free = that size minus it.
 * Otherwise used = everything under storage/ and free = what the disk reports.
 */
async function localStorage() {
  const root = app.makePath('storage')
  const videos = await folderSize(join(root, 'videos'))
  const kept = await folderSize(root)
  const diskGb = Number(await getSetting('uploads', 'disk_gb')) || 0

  let usedBytes = kept.bytes
  let freeBytes: number | null = null
  if (diskGb > 0) {
    usedBytes = await siteBytes()
    freeBytes = Math.max(0, diskGb * 1024 ** 3 - usedBytes)
  } else {
    try {
      const fsInfo = await statfs(root)
      freeBytes = Number(fsInfo.bavail) * Number(fsInfo.bsize)
    } catch {}
  }
  return {
    videos: size(videos.bytes),
    count: videos.count,
    other: size(usedBytes - videos.bytes),
    used: size(usedBytes),
    usedBytes,
    freeBytes,
    diskFree: size(freeBytes),
    planned: diskGb > 0,
    disk: diskGb > 0 ? `${diskGb} GB` : null,
  }
}

/** One bar of the disk chart: used and free as shares of the whole. */
function diskBar(name: string, used: number, free: number, offline: boolean) {
  const whole = used + free
  const pct = (n: number) => (whole > 0 ? Math.round((n / whole) * 1000) / 10 : 0)
  return {
    name,
    used: size(used),
    free: size(free),
    usedPct: pct(used),
    freePct: whole > 0 ? Math.max(0, 100 - pct(used)) : 0,
    offline,
  }
}

function gb(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return '—'
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
