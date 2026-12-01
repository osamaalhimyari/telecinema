import ScraperSite from '#models/scraper_site'
import {
  SCRAPER_PROVIDERS,
  invalidateScraperSites,
  isScraperProvider,
  normalizeSiteUrl,
} from '#services/scrapers/site_registry'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Manages the source urls every scraped provider walks (`scraper_sites`).
 *
 * Provider-agnostic on purpose: the screen renders one group per entry in
 * `SCRAPER_PROVIDERS`, so a new scraper gets this whole CRUD by registering a
 * key. The point of the screen is that these sites rotate their domain — an
 * admin pastes the new mirror here instead of a release going out.
 */
export default class ScraperSitesController {
  /** Every provider with its sites, in try order. */
  async index({ view }: HttpContext) {
    const sites = await ScraperSite.query()
      .orderBy('provider', 'asc')
      .orderBy('sort_order', 'asc')
      .orderBy('id', 'asc')

    const groups = Object.entries(SCRAPER_PROVIDERS).map(([key, meta]) => ({
      key,
      label: meta.label,
      hint: meta.hint,
      sites: sites.filter((s) => s.provider === key),
    }))

    // Rows whose provider is no longer registered would otherwise be invisible
    // and un-deletable, so surface them rather than silently dropping them.
    const orphans = sites.filter((s) => !isScraperProvider(s.provider))

    return view.render('admin/scrapers/index', { groups, orphans })
  }

  async store({ request, response, session }: HttpContext) {
    const provider = String(request.input('provider') ?? '').trim()
    if (!isScraperProvider(provider)) {
      session.flash('error', 'Unknown provider.')
      return response.redirect().back()
    }

    const url = normalizeSiteUrl(String(request.input('url') ?? ''))
    if (!url) {
      session.flash('error', 'Enter a valid site url, e.g. https://web5.topcinema.fan')
      return response.redirect().back()
    }

    const existing = await ScraperSite.query().where('provider', provider).where('url', url).first()
    if (existing) {
      session.flash('error', `${url} is already listed for ${SCRAPER_PROVIDERS[provider].label}.`)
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

    invalidateScraperSites(provider)
    session.flash('success', `Added ${url}.`)
    return response.redirect('/admin/scrapers')
  }

  async update({ params, request, response, session }: HttpContext) {
    const site = await ScraperSite.findOrFail(params.id)

    const url = normalizeSiteUrl(String(request.input('url') ?? ''))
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

    invalidateScraperSites(site.provider)
    session.flash('success', `Saved ${site.url}.`)
    return response.redirect('/admin/scrapers')
  }

  /**
   * Retires or restores a mirror. Preferred over deleting: these domains go
   * down and come back, and the url is the thing worth keeping.
   */
  async toggle({ params, response, session }: HttpContext) {
    const site = await ScraperSite.findOrFail(params.id)
    site.isActive = !site.isActive
    await site.save()

    invalidateScraperSites(site.provider)
    session.flash('success', `${site.url} is now ${site.isActive ? 'active' : 'disabled'}.`)
    return response.redirect('/admin/scrapers')
  }

  async destroy({ params, response, session }: HttpContext) {
    const site = await ScraperSite.findOrFail(params.id)
    const { url, provider } = site
    await site.delete()

    invalidateScraperSites(provider)
    session.flash('success', `Removed ${url}.`)
    return response.redirect('/admin/scrapers')
  }

  /** Blank stays null so the client falls back to its generic "Direct link N". */
  private labelOf(raw: unknown): string | null {
    const label = String(raw ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
    return label ? label.slice(0, 60) : null
  }
}
