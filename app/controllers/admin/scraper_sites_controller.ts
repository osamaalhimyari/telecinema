import ScraperSite from '#models/scraper_site'
import Source from '#models/source'
import { invalidateSources } from '#services/sources/registry'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Mirror urls of a source (`scraper_sites`, provider = `sources.key`). Shown
 * inside each source card on the admin Sources screen. These sites rotate
 * their domain — an admin pastes the new mirror here instead of a release
 * going out.
 */
export default class ScraperSitesController {
  async store({ request, response, session }: HttpContext) {
    const provider = String(request.input('provider') ?? '').trim()
    const source = await Source.query().where('key', provider).first()
    if (!source) {
      session.flash('error', 'Unknown provider.')
      return response.redirect().back()
    }

    const url = this.normalize(String(request.input('url') ?? ''))
    if (!url) {
      session.flash('error', 'Enter a valid site url, e.g. https://web5.topcinema.fan')
      return response.redirect().back()
    }

    const existing = await ScraperSite.query().where('provider', provider).where('url', url).first()
    if (existing) {
      session.flash('error', `${url} is already listed for ${source.nameEn}.`)
      return response.redirect().back()
    }

    const last = await ScraperSite.query()
      .where('provider', provider)
      .orderBy('sort_order', 'desc')
      .first()

    await ScraperSite.create({
      provider,
      label: this.labelOf(request.input('label')),
      url,
      isActive: true,
      sortOrder: (last?.sortOrder ?? -1) + 1,
    })

    invalidateSources(provider)
    session.flash('success', `Added ${url}.`)
    return response.redirect('/admin/sources')
  }

  async update({ params, request, response, session }: HttpContext) {
    const site = await ScraperSite.findOrFail(params.id)

    const url = this.normalize(String(request.input('url') ?? ''))
    if (!url) {
      session.flash('error', 'Enter a valid site url, e.g. https://web5.topcinema.fan')
      return response.redirect().back()
    }

    const clash = await ScraperSite.query()
      .where('provider', site.provider)
      .where('url', url)
      .whereNot('id', site.id)
      .first()
    if (clash) {
      session.flash('error', `${url} is already listed for this provider.`)
      return response.redirect().back()
    }

    site.url = url
    site.label = this.labelOf(request.input('label'))
    site.sortOrder = Number.parseInt(String(request.input('sort_order') ?? ''), 10) || 0
    await site.save()

    invalidateSources(site.provider)
    session.flash('success', `Saved ${site.url}.`)
    return response.redirect('/admin/sources')
  }

  /**
   * Retires or restores a mirror. Preferred over deleting: these domains go
   * down and come back, and the url is the thing worth keeping.
   */
  async toggle({ params, response, session }: HttpContext) {
    const site = await ScraperSite.findOrFail(params.id)
    site.isActive = !site.isActive
    await site.save()

    invalidateSources(site.provider)
    session.flash('success', `${site.url} is now ${site.isActive ? 'active' : 'disabled'}.`)
    return response.redirect('/admin/sources')
  }

  async destroy({ params, response, session }: HttpContext) {
    const site = await ScraperSite.findOrFail(params.id)
    const { url, provider } = site
    await site.delete()

    invalidateSources(provider)
    session.flash('success', `Removed ${url}.`)
    return response.redirect('/admin/sources')
  }

  /** Bare origin (`https://host`) of an admin-entered url, or null when unusable. */
  private normalize(input: string): string | null {
    const raw = input.trim()
    if (!raw) return null
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    try {
      const u = new URL(withScheme)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
      if (!u.hostname.includes('.')) return null
      return `${u.protocol}//${u.host}`
    } catch {
      return null
    }
  }

  /** Blank stays null so the client falls back to its generic "Direct link N". */
  private labelOf(raw: unknown): string | null {
    const label = String(raw ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
    return label ? label.slice(0, 60) : null
  }
}
