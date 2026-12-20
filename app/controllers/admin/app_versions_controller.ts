import AppVersion, { type AbiFile } from '#models/app_version'
import { inspectApk } from '#services/apk_inspector'
import { io } from '#start/socket'
import app from '@adonisjs/core/services/app'
import { unlink } from 'node:fs/promises'
import type { HttpContext } from '@adonisjs/core/http'

/** Largest APK we accept. Generous — release builds with assets can be big. */
const MAX_APK_SIZE = '500mb'

/** Coerces an HTML checkbox / form value to a boolean (absent → false). */
function toBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 'on' || value === '1' || value === 1
}

/** Trims a textarea value to a non-empty string, or null when blank. */
function cleanNotes(value: unknown): string | null {
  const text = String(value ?? '').trim()
  return text.length ? text.slice(0, 5000) : null
}

/**
 * The version-management dashboard. Listing, uploading (with on-server APK
 * scanning), editing the release notes + Force flag, blocking/unblocking, and
 * deleting builds. All actions are behind the `adminAuth` middleware.
 */
export default class AppVersionsController {
  /** Dashboard home — every build, newest first. */
  async index({ view }: HttpContext) {
    const versions = await AppVersion.query().orderBy('version_code', 'desc')
    return view.render('admin/versions/index', { versions })
  }

  /** Upload form. */
  async create({ view }: HttpContext) {
    return view.render('admin/versions/create')
  }

  /**
   * Accept one or more uploaded APKs of the SAME version, read their metadata,
   * and store them. Every APK is scanned at its temp path *before* anything is
   * moved into place, so a bad upload never leaves a file behind.
   *
   * Several files = the per-CPU builds of `flutter build apk --split-per-abi`
   * (optionally plus the universal one). An APK with exactly one ABI under
   * `lib/` is that ABI's split; one with none or several is the universal.
   * The row's main file is the universal when given, else arm64-v8a, else the
   * first split; the splits are listed in `abi_files`.
   *
   * The upload form posts via XHR so it can show a progress bar; for those
   * requests we answer with JSON ({ error } on failure, { redirect } on
   * success) instead of a redirect. A plain (no-JS) form submit still gets the
   * flash-and-redirect behaviour as a fallback.
   */
  async store({ request, response, session }: HttpContext) {
    const wantsJson = request.ajax()

    /** Report a validation failure as JSON (XHR) or a flashed redirect (no-JS). */
    const fail = (message: string) => {
      if (wantsJson) return response.status(422).json({ error: message })
      session.flash('error', message)
      return response.redirect().back()
    }

    // 'zip' is allowed too: the body parser sniffs each file's type from its
    // first bytes, and in a multi-file upload an APK was seen reported as a
    // plain zip. The `.apk` name is still required, and inspectApk() below
    // rejects anything that isn't a real Android build.
    const apks = request.files('apk', { extnames: ['apk', 'zip'], size: MAX_APK_SIZE })
    if (apks.length === 0) return fail('Please choose an APK file to upload.')
    for (const apk of apks) {
      if (!apk.isValid) return fail(`${apk.clientName}: ${apk.errors[0]?.message ?? 'invalid APK file.'}`)
      if (!apk.clientName.toLowerCase().endsWith('.apk')) return fail(`${apk.clientName} is not an .apk file.`)
      if (!apk.tmpPath) return fail('Upload failed — please try again.')
    }

    type Scanned = { apk: (typeof apks)[number]; info: Awaited<ReturnType<typeof inspectApk>> }
    const scanned: Scanned[] = []
    for (const apk of apks) {
      try {
        scanned.push({ apk, info: await inspectApk(apk.tmpPath!) })
      } catch {
        return fail(`Could not read ${apk.clientName}. Is it a valid Android build?`)
      }
    }

    // All files must be the same app and the same version.
    const first = scanned[0].info
    for (const { apk, info } of scanned) {
      if (info.packageName !== first.packageName) {
        return fail(`${apk.clientName} is a different app (${info.packageName}, expected ${first.packageName}).`)
      }
      if (info.versionName !== first.versionName) {
        return fail(`${apk.clientName} is version ${info.versionName}, expected ${first.versionName}. Upload one version at a time.`)
      }
    }

    // Sort into the universal build and the per-ABI splits.
    let universal: Scanned | null = null
    const splits = new Map<string, Scanned>()
    for (const item of scanned) {
      if (item.info.abis.length === 1) {
        const abi = item.info.abis[0]
        if (splits.has(abi)) return fail(`Two files are for the same CPU type (${abi}).`)
        splits.set(abi, item)
      } else {
        if (universal) return fail('Two universal APKs were chosen — upload only one.')
        universal = item
      }
    }

    // Reject only an exact duplicate (same name AND an overlapping build code).
    // Different builds may share a versionCode (e.g. you bump only the name
    // 1.0.5→1.0.6 keeping +1) — the update check ranks on the full version.
    const newCodes = new Set(scanned.map((x) => x.info.versionCode))
    const sameName = await AppVersion.query().where('version_name', first.versionName)
    const duplicate = sameName.find((row) => row.allVersionCodes.some((c) => newCodes.has(c)))
    if (duplicate) {
      return fail(`${duplicate.versionName} (build ${duplicate.versionCode}) is already uploaded.`)
    }

    const safeName = first.versionName.replace(/[^\w.-]/g, '_')
    const apkDir = app.makePath('storage/apks')

    const abiFiles: Record<string, AbiFile> = {}
    for (const [abi, { apk, info }] of splits) {
      const name = `telecinema-${safeName}-${info.versionCode}-${abi.replace(/[^\w.-]/g, '_')}.apk`
      await apk.move(apkDir, { name, overwrite: true })
      abiFiles[abi] = { fileName: name, fileSize: apk.size, versionCode: info.versionCode }
    }

    let main: AbiFile
    if (universal) {
      const name = `telecinema-${safeName}-${universal.info.versionCode}.apk`
      await universal.apk.move(apkDir, { name, overwrite: true })
      main = { fileName: name, fileSize: universal.apk.size, versionCode: universal.info.versionCode }
    } else {
      main = abiFiles['arm64-v8a'] ?? Object.values(abiFiles)[0]
    }

    const info = { versionName: first.versionName, versionCode: main.versionCode }
    const abiNote = splits.size ? ` — ${[...splits.keys()].join(', ')}${universal ? ' + universal' : ''}` : ''

    const isMandatory = toBool(request.input('is_mandatory'))
    await AppVersion.create({
      versionName: info.versionName,
      versionCode: info.versionCode,
      packageName: first.packageName,
      fileName: main.fileName,
      fileSize: main.fileSize,
      abiFiles: splits.size ? JSON.stringify(abiFiles) : null,
      releaseNotes: cleanNotes(request.input('release_notes')),
      isMandatory,
      status: 'published',
    })

    // Nudge every connected app to re-run its /api/app/version check right away,
    // so the in-app "update available" button/gate appears without waiting for
    // the next launch. Payload is informational only — the client re-checks over
    // REST and does the version-vs-installed comparison server-side as before.
    io?.emit('app_version_published', {
      versionName: info.versionName,
      versionCode: info.versionCode,
      forced: isMandatory,
    })

    // Flash is read on the next page load — works for both the XHR client
    // (which then navigates to /admin) and the no-JS redirect below.
    session.flash('success', `Uploaded ${info.versionName} (build ${info.versionCode})${abiNote}.`)
    if (wantsJson) return response.json({ redirect: '/admin' })
    return response.redirect('/admin')
  }

  /** Edit form for release notes + the Force flag (the APK itself is immutable). */
  async edit({ params, view, response }: HttpContext) {
    const version = await AppVersion.find(params.id)
    if (!version) return response.redirect('/admin')
    return view.render('admin/versions/edit', { version })
  }

  /** Persist release-notes / Force-flag edits. */
  async update({ params, request, response, session }: HttpContext) {
    const version = await AppVersion.findOrFail(params.id)
    version.releaseNotes = cleanNotes(request.input('release_notes'))
    version.isMandatory = toBool(request.input('is_mandatory'))
    await version.save()
    session.flash('success', `Updated ${version.versionName}.`)
    return response.redirect('/admin')
  }

  /** Kill-switch — block a build so it is force-updated off and never served. */
  async block({ params, response, session }: HttpContext) {
    const version = await AppVersion.findOrFail(params.id)
    version.status = 'blocked'
    await version.save()
    session.flash('success', `Blocked ${version.versionName} (build ${version.versionCode}).`)
    return response.redirect('/admin')
  }

  /** Re-publish a previously blocked build. */
  async unblock({ params, response, session }: HttpContext) {
    const version = await AppVersion.findOrFail(params.id)
    version.status = 'published'
    await version.save()
    session.flash('success', `Published ${version.versionName} (build ${version.versionCode}).`)
    return response.redirect('/admin')
  }

  /** Delete a build row and all its APK files (main + per-ABI splits). */
  async destroy({ params, response, session }: HttpContext) {
    const version = await AppVersion.findOrFail(params.id)
    for (const name of version.allFileNames) {
      await unlink(app.makePath('storage/apks', name)).catch(() => {})
    }
    await version.delete()
    session.flash('success', `Deleted ${version.versionName} (build ${version.versionCode}).`)
    return response.redirect('/admin')
  }
}
