import type { HttpContext } from '@adonisjs/core/http'
import { revokeWebSocketToken } from '#services/web_socket_token'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Silent auth middleware can be used as a global middleware to silent check
 * if the user is logged-in or not.
 *
 * The request continues as usual, even when the user is not logged-in. A
 * website session of a user blocked from the admin panel is ended here, so a
 * block takes effect on every page and media request, not only guarded ones.
 */
export default class SilentAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    await ctx.auth.check()

    const web = ctx.auth.use('web')
    if (web.user?.isBlocked) await web.logout()
    // The admin signed this user out of every device after this session
    // signed in (sessions from before this check have no sign-in time).
    else if (web.user?.signedOutAt) {
      const at = Number(ctx.session.get('auth_at') ?? 0)
      if (at < web.user.signedOutAt.toMillis()) {
        await revokeWebSocketToken(ctx.session)
        await web.logout()
      }
    }

    return next()
  }
}
