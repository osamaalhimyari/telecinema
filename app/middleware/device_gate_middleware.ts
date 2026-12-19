import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { deviceGate } from '#services/device_gate'

/**
 * Device approval (Admin → Devices, Settings → Devices). Runs right after the
 * sign-in middleware (`apiAuth` / `webAuth`) and stops a device that is
 * blocked, or still waiting for approval:
 *
 *   API calls       403 JSON `device_blocked` / `device_pending` + the code
 *   website pages   the "blocked" / "waiting for approval" page (`site: true`)
 *
 * Does nothing while the feature is switched off.
 */
export default class DeviceGateMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { site?: boolean } = {}) {
    // Whoever the sign-in middleware found, to show the account beside the device.
    const user = ctx.auth.use('api').user ?? ctx.auth.use('web').user ?? null
    const wantsJson = ctx.request.ajax() || ctx.request.accepts(['html', 'json']) === 'json'
    const allowed = await deviceGate(ctx, { page: !!options.site && !wantsJson, userId: (user as any)?.id ?? null })
    if (!allowed) return
    return next()
  }
}
