import ScraperSite from '#models/scraper_site'

/**
 * The registry of scraped providers and the shared accessor for their
 * admin-managed source urls (`scraper_sites`).
 *
 * Adding a provider is two steps: add a key here, and have its scraper call
 * {@link activeSites}. The admin screen, the try-order, the enable/disable and
 * the url allow-listing all come for free — nothing else is provider-aware.
 */

export interface ProviderMeta {
  /** Name shown in the admin screen. */
  label: string
  /** One line explaining what this provider is, shown under the group heading. */
  hint: string
  /**
   * Hostnames the scraper may follow beyond the configured sites themselves.
   *
   * These sites rotate their serving subdomain (`web4.` → `web5.` → …) and link
   * internally to whichever one is live, so following links strictly limited to
   * the configured hostnames would break the moment a page points at the next
   * mirror. The pattern keeps that tolerance scoped to the provider's own brand
   * domains instead of "any host we happen to find in the html".
   */
  hostPattern: RegExp
}

export const SCRAPER_PROVIDERS = {
  topcinema: {
    label: 'TopCinema',
    hint: 'Arabic catalogue. Seasons/episodes are parsed from the site html, then resolved to direct download links.',
    hostPattern: /(?:^|\.)topcinemaa?\.(?:fan|com)$/i,
  },
} satisfies Record<string, ProviderMeta>

export type ScraperProvider = keyof typeof SCRAPER_PROVIDERS

export function isScraperProvider(value: string): value is ScraperProvider {
  return Object.hasOwn(SCRAPER_PROVIDERS, value)
}

/** A configured source url, trimmed to what a scraper and the app both need. */
export interface SiteRow {
  id: number
  label: string | null
  url: string
}

/**
 * Sites are read on nearly every scrape but change only when an admin edits
 * them, so they are cached briefly rather than queried per request. The admin
 * controller drops the entry outright on write, making an edit take effect at
 * once; the TTL only covers writes made from somewhere else (a second process,
 * or straight SQL).
 */
const CACHE_MS = 60_000
const cache = new Map<string, { at: number; sites: SiteRow[] }>()

/** Active sites for [provider], in the order they should be tried. */
export async function activeSites(provider: ScraperProvider): Promise<SiteRow[]> {
  const hit = cache.get(provider)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.sites

  const rows = await ScraperSite.query()
    .where('provider', provider)
    .where('is_active', true)
    .orderBy('sort_order', 'asc')
    .orderBy('id', 'asc')

  const sites = rows.map((r) => ({ id: r.id, label: r.label, url: r.url }))
  cache.set(provider, { at: Date.now(), sites })
  return sites
}

/** Drops the cache so the next scrape sees an admin's edit immediately. */
export function invalidateScraperSites(provider?: string) {
  if (provider) cache.delete(provider)
  else cache.clear()
}

/**
 * Builds the predicate deciding whether the scraper may fetch a given hostname:
 * one of [sites]' own hosts (or a subdomain of one), or a host on the
 * provider's brand domains.
 *
 * Every url that reaches the network — links parsed out of a page, and page
 * urls handed back by the client — is filtered through this. Scraping moved
 * from the phone to the server, where an unchecked url is a request made from
 * inside our network rather than from the user's, so the parameter has to be
 * confined to the provider instead of trusted.
 */
export function hostAllowerFor(
  provider: ScraperProvider,
  sites: SiteRow[]
): (hostname: string) => boolean {
  const own = new Set<string>()
  for (const site of sites) {
    try {
      own.add(new URL(site.url).hostname.toLowerCase())
    } catch {
      // A malformed row simply contributes no hostname.
    }
  }
  const { hostPattern } = SCRAPER_PROVIDERS[provider]

  return (hostname: string) => {
    const h = hostname.toLowerCase()
    if (hostPattern.test(h)) return true
    for (const o of own) {
      if (h === o || h.endsWith(`.${o}`)) return true
    }
    return false
  }
}

/**
 * Normalizes an admin-entered site url to a bare origin (`https://host`), the
 * shape every scraper concatenates paths onto. Returns null when the input
 * isn't a usable http(s) url.
 */
export function normalizeSiteUrl(input: string): string | null {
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
