import type { HttpContext } from '@adonisjs/core/http'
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

    return next()
  }
}
