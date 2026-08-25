import { getEmojiCatalog } from '#services/emoji_catalog'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * The reaction-catalogue API consumed by the Flutter client. Stateless and
 * under `/api/*`, so it is exempt from CSRF (see `config/shield.ts`).
 */
export default class EmojisApiController {
  /**
   * GET /api/emojis?revision=<hash>
   *
   * Returns the whole catalogue — every emoji with its section, order, default
   * flag and vibration type, plus the pulse timings of each vibration type.
   *
   * The client caches the payload on disk and replays its stored `revision`.
   * When nothing has changed since, this answers `{ changed: false }` and skips
   * the ~90 rows, so the launch check stays cheap on a metered connection. The
   * client is expected to keep using its cache in that case (and on *any*
   * failure — the catalogue is not worth blocking a launch over).
   */
  async index({ request, response }: HttpContext) {
    const catalog = await getEmojiCatalog()
    const known = String(request.input('revision', '') || '')

    // Long-lived caches are wrong here (an admin edit must land promptly), but
    // the revision makes repeat calls cheap, so ask intermediaries not to cache.
    response.header('Cache-Control', 'no-cache')

    if (known && known === catalog.revision) {
      return response.json({
        success: true,
        data: { changed: false, revision: catalog.revision },
      })
    }

    return response.json({
      success: true,
      data: {
        changed: true,
        revision: catalog.revision,
        groups: catalog.groups,
        emojis: catalog.emojis,
      },
    })
  }
}
