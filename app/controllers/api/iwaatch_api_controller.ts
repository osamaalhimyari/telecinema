import { queryFrom, runSource } from '#services/sources/runner'
import { SourceError } from '#services/sources/errors'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Old iwaatch route, kept for app versions that call it directly. Same shape
 * as before; runs the `iwaatch` source script (resources/sources/iwaatch).
 *
 *   GET /api/iwaatch/resolve?title=<name>
 *   → `{ page, sources: [{ quality, label, url, kind, resolution, subtitle }] }`
 */
export default class IwaatchApiController {
  async resolve({ request, response }: HttpContext) {
    const title = String(request.input('title') ?? '').trim()
    if (!title) {
      return response.status(422).json({ success: false, message: 'title_required' })
    }
    try {
      const results = await runSource('iwaatch', 'find', queryFrom({ name: title }))
      const sources = results.map((r) => ({
        quality: r.quality ?? 'auto',
        label: r.label,
        url: r.url,
        kind: r.kind === 'hls' ? 'hls' : 'mp4',
        resolution: (r.extra?.resolution as string | null) ?? null,
        subtitle: r.subtitle,
      }))
      const page = (results[0]?.extra?.page as string | undefined) ?? null
      return response.json({ success: true, data: { page, sources } })
    } catch (error) {
      if (error instanceof SourceError && error.status < 500) {
        return response.status(404).json({ success: false, message: 'iwaatch_not_found' })
      }
      return response.status(502).json({ success: false, message: 'iwaatch_unavailable' })
    }
  }
}
