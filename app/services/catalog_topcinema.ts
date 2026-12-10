import { BROWSER_UA, CatalogError, readCapped } from '#services/catalog_http'
import { activeSites, hostAllowerFor } from '#services/scrapers/site_registry'

/*
|--------------------------------------------------------------------------
| TopCinema DISCOVERY for the website (seasons, episodes, movie pages)
|--------------------------------------------------------------------------
|
| Port of the app's on-device `TopcinemaScraper`. The app walks the site from
| the phone because the production server's IP is blocked there; a browser
| cannot read a cross-origin site, so the website has no choice but to walk it
| from this server. This works wherever the server can reach the site (e.g. a
| local machine) and fails with `topcinema_unavailable` / `_not_found` where it
| is blocked. Resolution (page → direct MP4) stays with the existing
| `/api/topcinema/resolve` route.
|
| Every url fetched — the picked mirror, a season page, and every redirect
| target — must belong to an admin-configured mirror (or the provider's brand
| domains), so this is not an open proxy.
*/

const LINK_RE = /href="(https:\/\/(?:[\w-]+\.)*topcinemaa?\.(?:fan|com)\/[^"]+)"/g
const ORDINALS = ['', 'الاول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر']

export interface TcSeason {
  number: number
  title: string
  url: string
}
export interface TcEpisode {
  number: number
  title: string
  url: string
}
export interface TcSeries {
  page: string
  seasons: TcSeason[]
  episodes: TcEpisode[]
}

interface Link {
  raw: string
  dec: string
}

async function allower() {
  const sites = await activeSites('topcinema')
  if (!sites.length) throw new CatalogError('topcinema_not_found', 404)
  return { sites, allowed: hostAllowerFor('topcinema', sites) }
}

/** Checks [url] against the configured mirrors and returns its origin form. */
export async function assertTopcinemaUrl(url: string): Promise<string> {
  const { allowed } = await allower()
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new CatalogError('topcinema_not_found', 404)
  }
  if (u.protocol !== 'https:' || !allowed(u.hostname)) throw new CatalogError('topcinema_not_found', 404)
  return u.toString()
}

/** The host must be one of the configured mirrors exactly (as `hosts` lists them). */
export async function assertTopcinemaHost(host: string): Promise<string> {
  const { sites } = await allower()
  const clean = host.replace(/\/+$/, '')
  const site = sites.find((s) => s.url.replace(/\/+$/, '') === clean)
  if (!site) throw new CatalogError('topcinema_not_found', 404)
  return site.url.replace(/\/+$/, '')
}

/**
 * GET with a browser UA; redirects are followed by hand so every hop is
 * checked against the mirrors. Null on a non-200 ("no page here"); a network
 * failure means the site is unreachable.
 */
async function get(url: string): Promise<string | null> {
  const { allowed } = await allower()
  let current = url
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(current)
    if (u.protocol !== 'https:' || !allowed(u.hostname)) return null
    let res: Response
    try {
      res = await fetch(u, {
        headers: { 'User-Agent': BROWSER_UA },
        redirect: 'manual',
        signal: AbortSignal.timeout(25_000),
      })
    } catch {
      throw new CatalogError('topcinema_unavailable')
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) return null
      current = new URL(loc, u).toString()
      continue
    }
    return res.status === 200 ? await readCapped(res, 3 * 1024 * 1024) : null
  }
  return null
}

function links(html: string): Link[] {
  const out: Link[] = []
  for (const m of html.matchAll(LINK_RE)) {
    let dec = m[1]
    try {
      dec = decodeURIComponent(m[1])
    } catch {}
    out.push({ raw: m[1], dec })
  }
  return out
}

const slugOf = (dec: string): string | null => dec.match(/مسلسل-(.+?)-(?:الموسم|مترجم)/)?.[1] ?? null

const slugify = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/\s+/g, '-')

function looksLikeSeries(html: string, slug: string): boolean {
  return links(html).some((l) => slugOf(l.dec) === slug && l.dec.includes('الحلقة'))
}

function parseSeries(url: string, html: string): TcSeries | null {
  let decUrl = url
  try {
    decUrl = decodeURIComponent(url)
  } catch {}
  const slug = slugOf(decUrl)
  if (!slug) return null

  const seenSeason = new Set<string>()
  const seasons: TcSeason[] = []
  for (const l of links(html)) {
    if (!l.dec.includes('/series/') || !l.dec.includes('الموسم') || l.dec.includes('الحلقة')) continue
    if (slugOf(l.dec) !== slug) continue
    const ord = l.dec.match(/الموسم-(.+?)-مترجم/)?.[1] ?? ''
    if (!ord || seenSeason.has(ord)) continue
    seenSeason.add(ord)
    const n = ORDINALS.indexOf(ord)
    seasons.push({ number: n > 0 ? n : 0, title: `الموسم ${ord}`, url: l.raw })
  }
  seasons.sort((a, b) => a.number - b.number)

  const seenEp = new Set<string>()
  const episodes: TcEpisode[] = []
  for (const l of links(html)) {
    if (!l.dec.includes('الحلقة') || !l.dec.includes('مترجمة')) continue
    if (slugOf(l.dec) !== slug || seenEp.has(l.raw)) continue
    seenEp.add(l.raw)
    const n = Number.parseInt(l.dec.match(/الحلقة-(\d+)/)?.[1] ?? '0', 10) || 0
    episodes.push({ number: n, title: `الحلقة ${n}`, url: l.raw })
  }
  episodes.sort((a, b) => a.number - b.number)

  if (!seasons.length && !episodes.length) return null
  return { page: url, seasons, episodes }
}

/** A series by editable name on the mirror the viewer picked. */
export async function topcinemaSeriesByName(name: string, host: string): Promise<TcSeries> {
  const base = await assertTopcinemaHost(host)
  const slug = slugify(name)
  const candidates = [
    `${base}/series/${encodeURIComponent(`مسلسل-${slug}-الموسم-الاول-مترجم`)}/`,
    `${base}/series/${encodeURIComponent(`مسلسل-${slug}-مترجم`)}/`,
  ]
  for (const url of candidates) {
    const html = await get(url)
    if (html && looksLikeSeries(html, slug)) {
      const parsed = parseSeries(url, html)
      if (parsed) return parsed
    }
  }

  const results = await get(`${base}/?s=${encodeURIComponent(slug.replace(/-/g, ' '))}`)
  if (!results) throw new CatalogError('topcinema_not_found', 404)
  const found = links(results)
  for (const l of found.filter((x) => x.dec.includes('/series/') && x.dec.includes('مسلسل-') && x.dec.includes(slug))) {
    const html = await get(l.raw)
    const parsed = html ? parseSeries(l.raw, html) : null
    if (parsed) return parsed
  }
  const ep = found.find((l) => l.dec.includes('الحلقة') && l.dec.includes('مسلسل-') && l.dec.includes(slug))
  const epSlug = ep ? slugOf(ep.dec) : null
  if (epSlug) {
    const url = `${base}/series/${encodeURIComponent(`مسلسل-${epSlug}-الموسم-الاول-مترجم`)}/`
    const html = await get(url)
    const parsed = html ? parseSeries(url, html) : null
    if (parsed) return parsed
  }
  throw new CatalogError('topcinema_not_found', 404)
}

/** A specific season page (when switching seasons, or a pasted series link). */
export async function topcinemaSeasonPage(url: string): Promise<TcSeries> {
  const safe = await assertTopcinemaUrl(url)
  const html = await get(safe)
  const parsed = html ? parseSeries(safe, html) : null
  if (!parsed) throw new CatalogError('topcinema_not_found', 404)
  return parsed
}

/** Candidate movie pages (best guess first) for the server to try resolving. */
export async function topcinemaMoviePages(name: string, host: string, year?: string): Promise<string[]> {
  const base = await assertTopcinemaHost(host)
  const slug = slugify(name)
  const y = /^\d{4}$/.test(year ?? '') && !slug.endsWith(`-${year}`) ? year : null

  /* The site's own search (may be blocked for server IPs — then it is simply skipped). */
  const searchP = get(`${base}/?s=${encodeURIComponent(slug.replace(/-/g, ' '))}`)
    .then((html) => {
      const film = html ? links(html).find((l) => l.dec.includes('فيلم-') && !l.dec.includes('الحلقة')) : null
      return film ? film.raw : null
    })
    .catch(() => null)

  /* Address patterns the site uses — current ones first ("…-2026-مترجم-اون-لاين"),
     then the older "فيلم-…-مترجم". Checked in parallel; only pages that exist are kept. */
  const guesses = [
    y ? `فيلم-${slug}-${y}-مترجم-اون-لاين` : null,
    `فيلم-${slug}-مترجم-اون-لاين`,
    y ? `فيلم-${slug}-${y}-مترجم` : null,
    `فيلم-${slug}-مترجم`,
  ]
    .filter((g): g is string => !!g)
    .map((g) => `${base}/${encodeURIComponent(g)}/`)
  const exists = await Promise.all(guesses.map((u) => get(u).then((html) => !!html).catch(() => false)))

  const pages: string[] = []
  const found = await searchP
  if (found) pages.push(found)
  guesses.forEach((u, i) => {
    if (exists[i] && !pages.includes(u)) pages.push(u)
  })
  /* Nothing confirmed: still hand back the classic guess, so the caller's
     "not found" message stays the same as before. */
  if (!pages.length) pages.push(guesses[guesses.length - 1])
  return pages
}
