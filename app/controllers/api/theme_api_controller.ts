import { activeEventTheme, eventThemeScript } from '#services/event_themes'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * GET /api/theme — the active event theme (Admin → Themes) for the app, or
 * `theme: null` when none is active. Public, so the sign-in page is themed
 * too. The app asks only when the launch check (GET /api/app/version →
 * `features.theme`) names a theme it does not have yet.
 */
export default class ThemeApiController {
  async show({ response }: HttpContext) {
    const theme = activeEventTheme()
    response.header('Cache-Control', 'no-cache')
    return response.json({
      success: true,
      data: { revision: theme?.revision ?? null, theme: theme?.config ?? null },
    })
  }

  /**
   * GET /theme-effects.js?v=<revision> — the active theme's particles and
   * character for the website's engine. The address changes with the theme,
   * so a browser may keep the answer for a long time.
   */
  async script({ request, response }: HttpContext) {
    const body = eventThemeScript(String(request.input('v') ?? ''))
    response.header('Content-Type', 'application/javascript; charset=utf-8')
    if (body === null) {
      response.header('Cache-Control', 'no-store')
      return response.send('')
    }
    response.header('Cache-Control', 'public, max-age=2592000, immutable')
    return response.send(body)
  }
}
