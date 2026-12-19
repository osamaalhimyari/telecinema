import type { HttpContext } from '@adonisjs/core/http'
import { readFile } from 'node:fs/promises'
import { SETTINGS_REGISTRY } from '#services/settings_registry'
import {
  getSetting,
  getStoredValue,
  saveSetting,
  saveSettingFile,
  clearSettingFile,
} from '#services/app_settings'

/**
 * Admin → Settings. Rendered from SETTINGS_REGISTRY: one card per section.
 * Secret values are never sent to the page — the field only says whether one
 * is saved, and can be replaced or cleared.
 */
export default class AdminSettingsController {
  async index({ view }: HttpContext) {
    const sections = []
    for (const section of SETTINGS_REGISTRY) {
      const fields = []
      for (const f of section.fields) {
        const stored = await getStoredValue(section.key, f.key)
        const hidden = f.type === 'secret' || f.type === 'file'
        const effective = hidden ? null : await getSetting(section.key, f.key)
        const fromEnv = !stored && !!f.env && !!process.env[f.env]
        fields.push({
          ...f,
          name: `${section.key}__${f.key}`,
          isSaved: !!stored,
          fromEnv,
          value: hidden ? '' : Array.isArray(effective) ? effective.join('\n') : String(effective ?? ''),
          checked: f.type === 'bool' ? effective === true : false,
        })
      }
      const enabled = section.toggle ? await getSetting<boolean>(section.key, section.toggle) : null
      sections.push({ ...section, fields, enabled })
    }
    return view.render('admin/settings/index', { sections })
  }

  /** POST /admin/settings/:section — saves one card. */
  async update({ params, request, response, session }: HttpContext) {
    const section = SETTINGS_REGISTRY.find((s) => s.key === params.section)
    if (!section) return response.redirect('/admin/settings')

    // Validate the whole card first, so a bad value saves nothing.
    for (const f of section.fields) {
      if (f.type !== 'number') continue
      const v = String(request.input(`${section.key}__${f.key}`, '')).trim()
      const n = Number(v)
      if (v !== '' && (!Number.isFinite(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max))) {
        session.flash('error', `${f.label} must be a number between ${f.min ?? '-∞'} and ${f.max ?? '∞'}.`)
        return response.redirect().back()
      }
    }

    for (const f of section.fields) {
      const name = `${section.key}__${f.key}`
      if (f.type === 'file') {
        if (request.input(`${name}__clear`)) {
          await clearSettingFile(section.key, f.key)
          continue
        }
        const file = request.file(name, { size: '2mb', extnames: ['txt'] })
        if (!file) continue
        if (!file.isValid || !file.tmpPath) {
          session.flash('error', `${f.label}: ${file.errors[0]?.message ?? 'invalid file'}`)
          return response.redirect().back()
        }
        await saveSettingFile(section.key, f.key, await readFile(file.tmpPath))
        continue
      }
      if (f.type === 'secret') {
        if (request.input(`${name}__clear`)) await saveSetting(section.key, f.key, null)
        else {
          // An empty field arrives as null (the body parser turns '' into null): keep the saved secret.
          const v = String(request.input(name) ?? '').trim()
          if (v) await saveSetting(section.key, f.key, v)
        }
        continue
      }
      if (f.type === 'bool') {
        await saveSetting(section.key, f.key, request.input(name) ? 'true' : 'false')
        continue
      }
      // An empty field arrives as null; never store the text "null".
      let v = String(request.input(name) ?? '').trim()
      if (f.type === 'number' && v !== '') v = String(Number(v))
      if (f.type === 'list') {
        v = v
          .split(/[\n,]/)
          .map((x) => x.trim())
          .filter(Boolean)
          .join('\n')
      }
      await saveSetting(section.key, f.key, v === '' ? null : v)
    }
    session.flash('success', `${section.title} saved.`)
    return response.redirect(`/admin/settings#${section.key}`)
  }
}
