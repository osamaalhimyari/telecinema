import { existsSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'
import AppVersion from '#models/app_version'
import { authEnforced } from '#services/access'
import { getSetting } from '#services/app_settings'
import { webSocketToken } from '#services/web_socket_token'

/**
 * Website pages that mirror the app's screens. Each page is a shell; its
 * script loads the data from the same /api routes the app uses (the session
 * cookie signs those calls in).
 *
 * Signed-out visitors are sent to the home page, which shows the sign-in.
 */
export default class WebPagesController {
  private async render(ctx: HttpContext, view: string, extra: Record<string, unknown> = {}) {
    const web = ctx.auth.use('web')
    const user = ((await web.check()) ? web.user : null) as User | null
    if (!user && authEnforced()) return ctx.response.redirect('/')
    // Pages still being built are not reachable yet.
    if (!existsSync(app.makePath('resources/views', `${view}.edge`))) return ctx.response.redirect('/')
    return ctx.view.render(view, {
      user,
      latestApp: await AppVersion.latestPublished(),
      wsToken: await webSocketToken(user, ctx.session),
      googleClientId: await getSetting<string>('google', 'web_client_id'),
      ...extra,
    })
  }

  group(ctx: HttpContext) {
    return this.render(ctx, 'pages/group', { groupId: Number(ctx.params.id) })
  }
  browse(ctx: HttpContext) {
    return this.render(ctx, 'pages/browse')
  }
  title(ctx: HttpContext) {
    return this.render(ctx, 'pages/title', { mediaType: ctx.params.type, mediaId: ctx.params.id })
  }
  cinemaTitle(ctx: HttpContext) {
    return this.render(ctx, 'pages/cinema_title', { mediaType: ctx.params.type, mediaId: ctx.params.id })
  }
  favorites(ctx: HttpContext) {
    return this.render(ctx, 'pages/favorites')
  }
  settings(ctx: HttpContext) {
    return this.render(ctx, 'pages/settings')
  }
  downloads(ctx: HttpContext) {
    return this.render(ctx, 'pages/downloads')
  }
  memes(ctx: HttpContext) {
    return this.render(ctx, 'pages/memes')
  }
}
