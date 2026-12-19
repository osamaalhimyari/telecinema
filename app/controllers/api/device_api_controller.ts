import type { HttpContext } from '@adonisjs/core/http'
import { devicesOn, peekDevice, pendingByDefault, requestDevice } from '#services/device_gate'

/**
 * GET /api/device — is the calling device allowed in? (Settings → Devices.)
 * Reads only: a device is first listed by a signed-in request.
 * `{ success, data: { enabled, state: approved|pending|blocked, code } }`
 */
export default class DeviceApiController {
  async show(ctx: HttpContext) {
    if (!(await devicesOn())) {
      return ctx.response.json({ success: true, data: { enabled: false, state: 'approved', code: null } })
    }
    const found = requestDevice(ctx)
    if (!found) {
      const state = (await pendingByDefault()) ? 'pending' : 'approved'
      return ctx.response.json({ success: true, data: { enabled: true, state, code: null } })
    }
    const result = await peekDevice(found)
    return ctx.response.json({ success: true, data: { enabled: true, state: result.state, code: result.code } })
  }
}
