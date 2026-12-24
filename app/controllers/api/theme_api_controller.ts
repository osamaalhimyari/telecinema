import { activeEventTheme } from '#services/event_themes'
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
}
