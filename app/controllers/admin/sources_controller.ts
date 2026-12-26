import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import Source from '#models/source'
import ScraperSite from '#models/scraper_site'
import { invalidateSources, sourceInfo } from '#services/sources/registry'
import { hasBundled, loadScript, pruneVersions, storedVersions, storeUpload } from '#services/sources/loader'
import { queryFrom, runSource } from '#services/sources/runner'
import { SourceError } from '#services/sources/errors'
import { checkSources, lastSourceCheckAt } from '#services/source_health'

/**
 * Admin → Sources. A source is a row + a script: drop a `.js` file to add a
 * source or a new version of one, then Test, turn it on, and its button shows
 * on every title page (web + app). Uploading a script runs that code on the
 * server — admin only, by design.
 */
export default class SourcesController {
  async index({ view }: HttpContext) {
    const rows = await Source.query().orderBy('sort_order', 'asc').orderBy('id', 'asc')
    const sites = await ScraperSite.query().orderBy('sort_order', 'asc').orderBy('id', 'asc')

    const cards = []
    for (const row of rows.filter((r) => !r.deletedAt)) {
      let info = null
      let loadError: string | null = null
      try {
        info = await sourceInfo(row)
      } catch (e) {
        loadError = e instanceof SourceError ? e.key : ((e as Error)?.message ?? String(e))
      }
      const uploads = await storedVersions(row.key)
      const versions = [...uploads]
      if (await hasBundled(row.key)) versions.push(0)
      cards.push({
        row,
        info,
        loadError,
        versions,
        hostsText: (row.hostList ?? []).join('\n'),
        sites: sites.filter((s) => s.provider === row.key),
      })
    }
    const deleted = rows.filter((r) => r.deletedAt)
    const checkedAt = lastSourceCheckAt()
    return view.render('admin/sources/index', {
      cards,
      deleted,
      lastCheck: checkedAt ? DateTime.fromMillis(checkedAt).toFormat('dd LLL HH:mm') : null,
    })
  }

  /** Drop one or more `.js` files: a new source, or a new version of an existing one. */
  async upload({ request, response, session }: HttpContext) {
    const files = request.files('scripts', { size: '1mb', extnames: ['js', 'mjs'] })
    const bad = files.find((f) => !f.isValid || !f.tmpPath)
    if (!files.length || bad) {
      session.flash('error', bad?.errors?.[0]?.message ?? 'Choose a .js script file.')
      return response.redirect('/admin/sources')
    }
    try {
      const { meta, version } = await storeUpload(
        files.map((f) => ({ clientName: f.clientName, tmpPath: f.tmpPath!, size: f.size })),
        async (key) => (await Source.query().where('key', key).first())?.version ?? 0
      )
      let row = await Source.query().where('key', meta.key).first()
      if (row) {
        row.version = version
        row.deletedAt = null
        row.lastError = null
        await row.save()
        session.flash('success', `${row.nameEn}: version ${version} is now in use.`)
      } else {
        const last = await Source.query().orderBy('sort_order', 'desc').first()
        const supports = Array.isArray(meta.supports) ? meta.supports : ['movie']
        row = await Source.create({
          key: meta.key,
          nameEn: meta.name.en.slice(0, 60),
          nameAr: (meta.name.ar || meta.name.en).slice(0, 60),
          icon: (meta.icon || 'link').slice(0, 30),
          supportsMovies: supports.includes('movie'),
          supportsSeries: supports.includes('series'),
          hosts: null,
          version,
          // New sources start off: Test first, then turn it on.
          isActive: false,
          sortOrder: (last?.sortOrder ?? -1) + 1,
        })
        session.flash('success', `Added ${row.nameEn}. Test it, then turn it on.`)
      }
      await pruneVersions(row.key, row.version)
      invalidateSources(row.key)
    } catch (e) {
      session.flash('error', `Upload refused: ${e instanceof SourceError ? e.key : ((e as Error)?.message ?? e)}`)
    }
    return response.redirect('/admin/sources')
  }

  async update({ params, request, response, session }: HttpContext) {
    const row = await Source.findOrFail(params.id)
    const text = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
    row.nameEn = text(request.input('name_en'), 60) || row.nameEn
    row.nameAr = text(request.input('name_ar'), 60) || row.nameEn
    row.icon = text(request.input('icon'), 30).replace(/[^\w-]/g, '') || 'link'
    row.supportsMovies = !!request.input('supports_movies')
    row.supportsSeries = !!request.input('supports_series')
    row.sortOrder = Number.parseInt(String(request.input('sort_order') ?? ''), 10) || 0
    const hosts = String(request.input('hosts') ?? '')
      .split(/[\s,]+/)
      .map((h) => h.trim().toLowerCase())
      .filter((h) => /^(\*|(\*\.)?[a-z0-9.-]+\.[a-z]{2,})$/.test(h))
    row.hosts = hosts.length ? JSON.stringify([...new Set(hosts)]) : null
    await row.save()
    invalidateSources(row.key)
    session.flash('success', `Saved ${row.nameEn}.`)
    return response.redirect('/admin/sources')
  }

  async toggle({ params, response, session }: HttpContext) {
    const row = await Source.findOrFail(params.id)
    if (!row.isActive) {
      try {
        await loadScript(row.key, row.version)
      } catch (e) {
        session.flash('error', `${row.nameEn} cannot be turned on: its script does not load (${e instanceof SourceError ? e.key : e}).`)
        return response.redirect('/admin/sources')
      }
    }
    row.isActive = !row.isActive
    await row.save()
    invalidateSources(row.key)
    session.flash('success', `${row.nameEn} is now ${row.isActive ? 'on' : 'off'}.`)
    return response.redirect('/admin/sources')
  }

  /** Switch to another stored version (roll back / forward). 0 = the copy shipped with the site. */
  async useVersion({ params, request, response, session }: HttpContext) {
    const row = await Source.findOrFail(params.id)
    const version = Number.parseInt(String(request.input('version') ?? ''), 10)
    const available = await storedVersions(row.key)
    if (!(version === 0 ? await hasBundled(row.key) : available.includes(version))) {
      session.flash('error', 'That version is not on the server.')
      return response.redirect('/admin/sources')
    }
    try {
      await loadScript(row.key, version)
    } catch (e) {
      session.flash('error', `Version ${version} does not load: ${e instanceof SourceError ? e.key : e}`)
      return response.redirect('/admin/sources')
    }
    row.version = version
    row.lastError = null
    await row.save()
    invalidateSources(row.key)
    session.flash('success', `${row.nameEn} now uses ${version === 0 ? 'the built-in version' : `version ${version}`}.`)
    return response.redirect('/admin/sources')
  }

  /** Soft delete: the row and its files stay, so it can be restored. */
  async destroy({ params, response, session }: HttpContext) {
    const row = await Source.findOrFail(params.id)
    row.deletedAt = DateTime.now()
    row.isActive = false
    await row.save()
    invalidateSources(row.key)
    session.flash('success', `Deleted ${row.nameEn}. It can be restored below.`)
    return response.redirect('/admin/sources')
  }

  async restore({ params, response, session }: HttpContext) {
    const row = await Source.findOrFail(params.id)
    row.deletedAt = null
    await row.save()
    invalidateSources(row.key)
    session.flash('success', `Restored ${row.nameEn} (off — turn it on when ready).`)
    return response.redirect('/admin/sources')
  }

  /** Runs the health check on every switched-on source now. */
  async checkAll({ response, session }: HttpContext) {
    const results = await checkSources()
    const failed = results.filter((r) => !r.ok)
    if (!results.length) session.flash('error', 'No source is switched on.')
    else if (failed.length) session.flash('error', `${failed.length} of ${results.length} failed: ${failed.map((f) => f.name).join(', ')}.`)
    else session.flash('success', `All ${results.length} sources answered.`)
    return response.redirect('/admin/sources')
  }

  /** Runs the script on a title and returns what it found (JSON, for the Test box). */
  async test({ params, request, response }: HttpContext) {
    const row = await Source.findOrFail(params.id)
    invalidateSources(row.key)
    const op = request.input('op') === 'episodes' ? 'episodes' : request.input('op') === 'resolve' ? 'resolve' : 'find'
    const started = Date.now()
    try {
      let data: unknown
      if (op === 'resolve') {
        let ref: unknown = String(request.input('ref') ?? '')
        try {
          ref = JSON.parse(ref as string)
        } catch {}
        data = await runSource(row.key, 'resolve', ref, { allowInactive: true })
      } else if (op === 'episodes') {
        data = await runSource(row.key, 'episodes', queryFrom({ ...request.all(), type: 'series' }), { allowInactive: true })
      } else {
        data = await runSource(row.key, 'find', queryFrom(request.all()), { allowInactive: true })
      }
      return response.json({ success: true, ms: Date.now() - started, data })
    } catch (e) {
      const message = e instanceof SourceError ? e.key : ((e as Error)?.message ?? String(e))
      return response.json({ success: false, ms: Date.now() - started, message })
    }
  }
}
