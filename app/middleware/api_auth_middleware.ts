import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type User from '#models/user'
import { authEnforced } from '#services/access'
import { isSocketOnlyToken } from '#services/web_socket_token'
import { deviceGate } from '#services/device_gate'

/**
 * Authenticates app/API requests.
 *
 *  - A valid Bearer token (or, for `allowSession`, a website session) → the
 *    request continues with that user. A blocked user gets 403. Website
 *    calls that change data must also send `X-WP-Web: 1` (CSRF guard).
 *  - No/invalid credentials → 401, unless sign-in is not enforced (rollout
 *    window), in which case the request continues in legacy open mode.
 *
 * Responses use the `{ success, message }` envelope the app expects (never a
 * redirect to a login page).
 */
declare module '@adonisjs/core/http' {
  interface HttpContext {
    /** Website user calling /api with the session cookie (no Bearer token). */
    sessionApiUser?: User | null
  }
}

export default class ApiAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { allowSession?: boolean } = {}) {
    let user: User | null = null
    const api = ctx.auth.use('api')
    if ((await api.check()) && !isSocketOnlyToken(api.user)) {
      user = api.user as unknown as User
    } else if (options.allowSession && !ctx.request.header('authorization')) {
      // The website's own pages: the session cookie stands in for the token.
      const web = ctx.auth.use('web')
      if (await web.check()) user = web.user as unknown as User
      // Cookies ride along on cross-site requests, so anything that changes
      // data must carry a header only our own scripts send (a cross-site form
      // cannot set it, and there is no CORS to allow it).
      const method = ctx.request.method()
      if (user && method !== 'GET' && method !== 'HEAD' && ctx.request.header('x-wp-web') !== '1') {
        return ctx.response.status(403).json({ success: false, message: 'csrf' })
      }
      ctx.sessionApiUser = user
    }

    if (user?.isBlocked) {
      return ctx.response.status(403).json({ success: false, message: 'account_blocked' })
    }
    if (!user && authEnforced()) {
      return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    }
    // Settings → Devices: a pending or blocked device gets 403 here.
    if (!(await deviceGate(ctx, { page: false, userId: user?.id }))) return
    return next()
  }
}
