import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { authEnforced } from '#services/access'
import { deviceGate } from '#services/device_gate'

/**
 * Website pages and their XHR endpoints: need a signed-in (Google) session
 * user, unless sign-in is not enforced (rollout window). Pages redirect to the
 * home page (which shows the sign-in button); XHR calls get JSON 401. A blocked
 * user is signed out.
 */
export default class WebAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const web = ctx.auth.use('web')
    const user = web.user ?? ((await web.check()) ? web.user : null)
    const wantsJson = ctx.request.ajax() || ctx.request.accepts(['html', 'json']) === 'json'

    if (user?.isBlocked) {
      await web.logout()
      if (wantsJson) return ctx.response.status(403).json({ error: 'account_blocked' })
      ctx.session.flash('error', 'Your account is blocked.')
      return ctx.response.redirect('/')
    }
    if (!user && authEnforced()) {
      if (wantsJson) return ctx.response.status(401).json({ error: 'Please sign in.' })
      // A shared room link keeps its address (`/?next=/room/…`): signing in
      // returns to it, and the "Open in the app?" question can hand it over.
      const path = ctx.request.url()
      if (ctx.request.method() === 'GET' && /^\/room\/[^/]+$/.test(path)) {
        return ctx.response.redirect(`/?next=${encodeURIComponent(path)}`)
      }
      return ctx.response.redirect('/')
    }
    // Settings → Devices: a pending or blocked browser gets the waiting page.
    if (!(await deviceGate(ctx, { page: !wantsJson, userId: user?.id }))) return
    return next()
  }
}
