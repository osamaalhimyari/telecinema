import { readFile } from 'node:fs/promises'
import EventTheme from '#models/event_theme'
import {
  MAX_THEME_BYTES,
  ThemeError,
  parseTheme,
  refreshEventTheme,
  setActiveEventTheme,
  themeListName,
  themeToStoredJson,
  type ThemeConfig,
} from '#services/event_themes'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Admin → Themes: event themes for the website and the app.
 *
 * A theme is one JSON file (see `#services/event_themes` for the format):
 * colours, particles and one moving character. Upload adds it, or replaces
 * the theme with the same `key`. One theme, or none, is active for everyone.
 */
export default class ThemesController {
  async index({ view }: HttpContext) {
    const rows = await EventTheme.query().orderBy('name', 'asc')
    const themes = rows.map((row) => {
      let config: ThemeConfig | null = null
      try {
        config = parseTheme(row.config)
      } catch {
        // A row this version cannot read: listed, so it can be removed.
      }
      const dark = config?.colors.dark ?? config?.colors.light ?? {}
      return {
        id: row.id,
        key: row.key,
        name: row.name,
        active: !!row.active,
        readable: !!config,
        nameAr: config?.name.ar ?? '',
        swatches: [dark.accent, dark.accentAlt, dark.background, dark.surface].filter(Boolean),
        particles: (config?.particles ?? [])
          .map((p) => `${p.pictures.length ? `${p.count} pictures` : p.glyphs.join(' ')} (${p.kind})`)
          .join(', '),
        character: config?.character ? config.character.motion : '',
        sizeKb: Math.max(1, Math.round(Buffer.byteLength(row.config, 'utf8') / 1024)),
        updatedAt: row.updatedAt,
      }
    })
    return view.render('admin/themes/index', { themes, hasActive: themes.some((t) => t.active) })
  }

  /** Adds a theme from an uploaded .json file, or replaces the one with the same key. */
  async store({ request, response, session }: HttpContext) {
    const file = request.file('file', { size: `${Math.ceil(MAX_THEME_BYTES / 1024)}kb`, extnames: ['json'] })
    if (!file) {
      session.flash('error', 'Choose a theme file (.json).')
      return response.redirect('/admin/themes')
    }
    if (!file.isValid || !file.tmpPath) {
      session.flash('error', file.errors[0]?.message || 'The file could not be read.')
      return response.redirect('/admin/themes')
    }
    let config: ThemeConfig
    try {
      config = parseTheme(await readFile(file.tmpPath, 'utf8'))
    } catch (error) {
      session.flash('error', error instanceof ThemeError ? `Theme not added: ${error.message}` : 'The file could not be read.')
      return response.redirect('/admin/themes')
    }
    const existing = await EventTheme.findBy('key', config.key)
    const row = existing ?? new EventTheme()
    row.key = config.key
    row.name = themeListName(config)
    row.config = themeToStoredJson(config)
    if (!existing) row.active = false
    await row.save()
    await refreshEventTheme()
    session.flash(
      'success',
      existing
        ? `"${row.name}" was replaced${row.active ? ' and is live now' : ''}.`
        : `"${row.name}" was added. Activate it to show it to everyone.`
    )
    return response.redirect('/admin/themes')
  }

  async activate({ params, response, session }: HttpContext) {
    const row = await EventTheme.findOrFail(params.id)
    try {
      parseTheme(row.config)
    } catch {
      session.flash('error', `"${row.name}" cannot be read by this version. Upload it again.`)
      return response.redirect('/admin/themes')
    }
    await setActiveEventTheme(row.id)
    session.flash('success', `"${row.name}" is now the theme. The website shows it on the next page; the app when it is opened next.`)
    return response.redirect('/admin/themes')
  }

  /** Back to the normal look. */
  async off({ response, session }: HttpContext) {
    await setActiveEventTheme(null)
    session.flash('success', 'No theme is active: the normal look is back.')
    return response.redirect('/admin/themes')
  }

  async destroy({ params, response, session }: HttpContext) {
    const row = await EventTheme.findOrFail(params.id)
    const name = row.name
    await row.delete()
    await refreshEventTheme()
    session.flash('success', `Deleted "${name}".`)
    return response.redirect('/admin/themes')
  }

  /** The theme file, to keep or to change into a new theme. */
  async download({ params, response }: HttpContext) {
    const row = await EventTheme.findOrFail(params.id)
    let text = row.config
    try {
      text = JSON.stringify(JSON.parse(row.config), null, 2)
    } catch {}
    response.header('Content-Type', 'application/json; charset=utf-8')
    response.header('Content-Disposition', `attachment; filename="theme-${row.key}.json"`)
    return response.send(text)
  }
}
