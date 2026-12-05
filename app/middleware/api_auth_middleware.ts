import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { authEnforced, requestUser } from '#services/access'

/**
 * Authenticates app/API requests.
 *
 *  - A valid Bearer token (or, for `allowSession`, a website session) → the
 *    request continues with that user. A blocked user gets 403.
 *  - No/invalid credentials → 401, unless sign-in is not enforced (rollout
 *    window), in which case the request continues in legacy open mode.
 *
 * Responses use the `{ success, message }` envelope the app expects (never a
 * redirect to a login page).
 */
export default class ApiAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { allowSession?: boolean } = {}) {
    let user = null
    if (options.allowSession) {
      user = await requestUser(ctx)
    } else {
      const api = ctx.auth.use('api')
      if (await api.check()) user = api.user
    }

    if (user?.isBlocked) {
      return ctx.response.status(403).json({ success: false, message: 'account_blocked' })
    }
    if (!user && authEnforced()) {
      return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    }
    return next()
  }
}
