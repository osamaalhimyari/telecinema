/*
 * TopCinema — Arabic catalogue with direct MP4 downloads on its "vidtube" file host.
 *
 *   movie   : find(name, year)   → guesses + site search → page → qualities
 *   series  : episodes(name)     → seasons + episodes (page urls as refs)
 *             episodes(seasonRef)→ another season's episodes
 *             resolve(page url)  → qualities
 *   a pasted page link works in both find and episodes.
 *
 * The file host binds each mp4 link to the IP that asked for it, so these
 * links play for the server (download rooms, relayed streams), not directly
 * for viewers. The site may block datacenter IPs; then this source returns
 * `topcinema_unavailable` and the app keeps its own phone-side search.
 * Contract: instructions/04-writing-a-source-script.md
 */

export const meta = {
  key: 'topcinema',
  name: { en: 'Direct download', ar: 'تحميل مباشر' },
  icon: 'download',
  supports: ['movie', 'series'],
  // Like the old built-in resolver: the page must be on a TopCinema mirror
  // (checked in resolvePage), then redirects are followed to any public host —
  // the site and its file host keep moving domains (web5 → web6, vidtube CDNs).
  hosts: ['*'],
  askName: true,
  acceptsLink: true,
}

const NOT_FOUND = 'topcinema_not_found'
const UNAVAILABLE = 'topcinema_unavailable'
// Any https link; which hosts count as "the site" is decided by isSiteHost —
// the TopCinema brand domains, every mirror the admin added (Admin → Sources),
// and wherever those redirect to. The site picks the domain by the visitor's
// country: web6.topcinema.fan inside Saudi Arabia, topcineema.com outside it.
const HREF_RE = /href="(https:\/\/[^"\/]+\/[^"]+)"/g
const BRAND_HOST = /(?:^|\.)topcine+ma+\.[a-z]{2,10}$/i
/** Base domains the site's own pages were served from (learned from redirects). */
const servedFrom = new Set()
const ORDINALS = ['', 'الاول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر']
const QUALITY_ORDER = ['x', 'h', 'n', 'l']
const VIDTUBE_LINK = /href="(https:\/\/(?:[\w-]+\.)?vidtube\.one\/d\/[^"]+\.html)"/i
const VIDTUBE_PRO_LINK = /href="(https:\/\/(?:[\w-]+\.)?vidtube\.one\/d\/[^"]+\.html)"[^>]*class="[^"]*proServer/i
const VIDTUBE_HOST = /^(?:[\w-]+\.)?vidtube\.one$/i
const pad = (n) => String(n).padStart(2, '0')

/* ---- fetching -------------------------------------------------------------- */

/** Page html on 200, null for "no page here" (or a host outside the list); throws when the site is down. */
async function get(ctx, url, referer) {
  let r
  try {
    r = await ctx.request(url, { headers: referer ? { Referer: referer } : {} })
  } catch (e) {
    if (e && e.key === 'source_blocked_host') return null
    if (e && e.key === 'source_bad_url') return null
    ctx.unavailable(UNAVAILABLE)
  }
  if (r.status !== 200) return null
  const served = hostOf(r.url)
  if (served && isSiteHost(ctx, hostOf(url))) servedFrom.add(baseDomain(served))
  return r.body
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** example.com for web6.example.com (last two labels). */
const baseDomain = (host) => String(host).toLowerCase().split('.').slice(-2).join('.')

/** True for a TopCinema brand host, or a host on the domain of an admin mirror or of where one redirects to. */
function isSiteHost(ctx, host) {
  if (BRAND_HOST.test(host)) return true
  if (!host) return false
  const base = baseDomain(host)
  return servedFrom.has(base) || ctx.sites().some((s) => baseDomain(hostOf(s)) === base)
}

function links(ctx, html) {
  const out = []
  for (const m of html.matchAll(HREF_RE)) {
    if (isSiteHost(ctx, hostOf(m[1]))) out.push({ raw: m[1], dec: ctx.decode(m[1]) })
  }
  return out
}

const slugOf = (dec) => dec.match(/مسلسل-(.+?)-(?:الموسم|مترجم)/)?.[1] ?? null
const nameSlug = (s) => String(s).trim().toLowerCase().replace(/['’`]/g, '').replace(/\s+/g, '-')

/** A pasted link → normalized page url (no trailing download/ or watch/), else null. */
function asLink(ctx, input) {
  let s = String(input || '').trim()
  if (!s || s.includes(' ')) return null
  if (!/^https?:\/\//i.test(s)) {
    if (!/^[\w-]+(\.[\w-]+)+\//.test(s)) return null
    s = 'https://' + s
  }
  let u
  try {
    u = new URL(s)
  } catch {
    return null
  }
  const segs = u.pathname.split('/').filter(Boolean)
  while (segs.length && ['download', 'watch'].includes(ctx.decode(segs[segs.length - 1]))) segs.pop()
  if (!segs.length) return null
  return 'https://' + u.host + '/' + segs.join('/') + '/'
}

/* ---- series ---------------------------------------------------------------- */

function looksLikeSeries(ctx, html, slug) {
  return links(ctx, html).some((l) => slugOf(l.dec) === slug && l.dec.includes('الحلقة'))
}

function parseSeries(ctx, url, html) {
  const slug = slugOf(ctx.decode(url))
  if (!slug) return null
  const seenSeason = new Set()
  const seasons = []
  for (const l of links(ctx, html)) {
    if (!l.dec.includes('/series/') || !l.dec.includes('الموسم') || l.dec.includes('الحلقة')) continue
    if (slugOf(l.dec) !== slug) continue
    const ord = l.dec.match(/الموسم-(.+?)-مترجم/)?.[1] ?? ''
    if (!ord || seenSeason.has(ord)) continue
    seenSeason.add(ord)
    const n = ORDINALS.indexOf(ord)
    seasons.push({ number: n > 0 ? n : 0, title: `الموسم ${ord}`, ref: l.raw })
  }
  seasons.sort((a, b) => a.number - b.number)

  const seenEp = new Set()
  const episodes = []
  for (const l of links(ctx, html)) {
    if (!l.dec.includes('الحلقة') || !l.dec.includes('مترجمة')) continue
    if (slugOf(l.dec) !== slug || seenEp.has(l.raw)) continue
    seenEp.add(l.raw)
    const n = parseInt(l.dec.match(/الحلقة-(\d+)/)?.[1] ?? '0', 10) || 0
    episodes.push({ number: n, title: `الحلقة ${n}`, ref: l.raw })
  }
  episodes.sort((a, b) => a.number - b.number)
  if (!seasons.length && !episodes.length) return null

  const ord = ctx.decode(url).match(/الموسم-(.+?)-مترجم/)?.[1]
  const current = ord ? ORDINALS.indexOf(ord) : -1
  return { page: url, season: current > 0 ? current : null, seasons, episodes }
}

async function seriesByName(ctx, name) {
  const base = ctx.site()
  if (!base) ctx.fail(NOT_FOUND, 404)
  const slug = nameSlug(name)
  for (const url of [
    `${base}/series/${encodeURIComponent(`مسلسل-${slug}-الموسم-الاول-مترجم`)}/`,
    `${base}/series/${encodeURIComponent(`مسلسل-${slug}-مترجم`)}/`,
  ]) {
    const html = await get(ctx, url)
    if (html && looksLikeSeries(ctx, html, slug)) {
      const parsed = parseSeries(ctx, url, html)
      if (parsed) return parsed
    }
  }
  const results = await get(ctx, `${base}/?s=${encodeURIComponent(slug.replace(/-/g, ' '))}`)
  if (!results) ctx.fail(NOT_FOUND, 404)
  const found = links(ctx, results)
  for (const l of found.filter((x) => x.dec.includes('/series/') && x.dec.includes('مسلسل-') && x.dec.includes(slug))) {
    const html = await get(ctx, l.raw)
    const parsed = html ? parseSeries(ctx, l.raw, html) : null
    if (parsed) return parsed
  }
  const ep = found.find((l) => l.dec.includes('الحلقة') && l.dec.includes('مسلسل-') && l.dec.includes(slug))
  const epSlug = ep ? slugOf(ep.dec) : null
  if (epSlug) {
    const url = `${base}/series/${encodeURIComponent(`مسلسل-${epSlug}-الموسم-الاول-مترجم`)}/`
    const html = await get(ctx, url)
    const parsed = html ? parseSeries(ctx, url, html) : null
    if (parsed) return parsed
  }
  ctx.fail(NOT_FOUND, 404)
}

async function seasonPage(ctx, url) {
  const html = await get(ctx, String(url))
  const parsed = html ? parseSeries(ctx, String(url), html) : null
  if (!parsed) ctx.fail(NOT_FOUND, 404)
  return parsed
}

/* ---- movie pages ----------------------------------------------------------- */

async function moviePages(ctx, name, year) {
  const base = ctx.site()
  if (!base) ctx.fail(NOT_FOUND, 404)
  const slug = nameSlug(name)
  const y = /^\d{4}$/.test(year ?? '') && !slug.endsWith(`-${year}`) ? year : null

  const searchP = get(ctx, `${base}/?s=${encodeURIComponent(slug.replace(/-/g, ' '))}`)
    .then((html) => {
      const film = html ? links(ctx, html).find((l) => l.dec.includes('فيلم-') && !l.dec.includes('الحلقة')) : null
      return film ? film.raw : null
    })
    .catch(() => null)

  const guesses = [
    y ? `فيلم-${slug}-${y}-مترجم-اون-لاين` : null,
    `فيلم-${slug}-مترجم-اون-لاين`,
    y ? `فيلم-${slug}-${y}-مترجم` : null,
    `فيلم-${slug}-مترجم`,
  ]
    .filter(Boolean)
    .map((g) => `${base}/${encodeURIComponent(g)}/`)
  const exists = await Promise.all(guesses.map((u) => get(ctx, u).then((h) => !!h).catch(() => false)))

  const pages = []
  const found = await searchP
  if (found) pages.push(found)
  guesses.forEach((u, i) => {
    if (exists[i] && !pages.includes(u)) pages.push(u)
  })
  if (!pages.length) pages.push(guesses[guesses.length - 1])
  return pages
}

/* ---- resolving a page to mp4 links ----------------------------------------- */

const clean = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

function sizeMbOf(label) {
  const gb = label.match(/([\d.]+)\s*GB/i)
  if (gb) return Number(gb[1]) * 1024
  const mb = label.match(/([\d.]+)\s*MB/i)
  return mb ? Number(mb[1]) : null
}

async function resolvePage(ctx, pageUrl) {
  const page = String(pageUrl || '')
  if (!/^https:\/\//i.test(page)) ctx.fail(NOT_FOUND, 404)
  if (!isSiteHost(ctx, hostOf(page))) ctx.fail(NOT_FOUND, 404)

  const body = await get(ctx, page.endsWith('/') ? `${page}download/` : `${page}/download/`)
  const vt = body ? (body.match(VIDTUBE_PRO_LINK)?.[1] ?? body.match(VIDTUBE_LINK)?.[1] ?? null) : null
  if (!vt) ctx.fail(NOT_FOUND, 404)

  const parsed = new URL(vt)
  const id = vt.match(/\/d\/([^./]+)\.html/)?.[1]
  if (!VIDTUBE_HOST.test(parsed.hostname) || !id) ctx.fail(NOT_FOUND, 404)
  const referer = `${new URL(page).origin}/`
  const vb = await get(ctx, vt, referer)
  if (!vb) ctx.fail(NOT_FOUND, 404)

  const variants = new Map()
  for (const m of vb.matchAll(new RegExp(`href="/d/(${id}_([xhnl]))"[^>]*>(.*?)</a>`, 'gs'))) variants.set(m[2], clean(m[3]))
  if (!variants.size) ctx.fail(NOT_FOUND, 404)

  const resolved = await Promise.all(
    QUALITY_ORDER.filter((q) => variants.has(q)).map(async (q) => {
      const label = variants.get(q)
      try {
        const html = await get(ctx, `${parsed.origin}/d/${id}_${q}`, vt)
        const url = html?.match(/https?:\/\/[^"'\s]+\.mp4[^"'\s]*/)?.[0]
        if (!url) return null
        const sizeMb = sizeMbOf(label)
        return {
          label,
          quality: label.match(/\d{3,4}p/)?.[0] ?? q.toUpperCase(),
          size: sizeMb != null ? Math.round(sizeMb * 1024 * 1024) : null,
          kind: 'mp4',
          url,
          direct: false,
          extra: { quality: q, resolution: label.match(/(\d{3,4}x\d{3,4})/)?.[1] ?? null, sizeMb, page },
        }
      } catch {
        return null
      }
    })
  )
  const list = resolved.filter(Boolean)
  if (!list.length) ctx.fail(NOT_FOUND, 404)
  return list
}

/* ---- contract --------------------------------------------------------------- */

/** Movie: the editable name (or a pasted page link) → qualities. */
export async function find(ctx, q) {
  const link = asLink(ctx, q.link || q.name)
  if (link) return resolvePage(ctx, link)
  const pages = await moviePages(ctx, q.name, q.year)
  for (const p of pages) {
    try {
      return await resolvePage(ctx, p)
    } catch (e) {
      if (e && e.key === NOT_FOUND) continue
      throw e
    }
  }
  ctx.fail(NOT_FOUND, 404)
}

/** Series: seasons + episodes by name, by season ref, or from a pasted link. */
export async function episodes(ctx, q) {
  if (q.seasonRef) return seasonPage(ctx, q.seasonRef)
  const link = asLink(ctx, q.link || q.name)
  if (!link) return seriesByName(ctx, q.name)

  const dec = ctx.decode(link)
  const slug = dec.match(/(?:مسلسل|فيلم|انمي)-(.+?)-(?:الموسم|الحلقة|مترجم)/)?.[1] ?? null
  const linkTitle = slug ? slug.replace(/-/g, ' ') : q.title
  const isEpisode = dec.includes('الحلقة')
  if (!isEpisode && dec.includes('/series/')) return seasonPage(ctx, link)

  // A movie or one episode: resolve it straight away.
  let name = linkTitle
  if (isEpisode) {
    const ep = parseInt(dec.match(/الحلقة-(\d+)/)?.[1] ?? '', 10)
    const ord = dec.match(/الموسم-(.+?)-/)?.[1]
    const season = ord ? ORDINALS.indexOf(ord) : -1
    if (ep) name = season > 0 ? `${linkTitle} — S${pad(season)}E${pad(ep)}` : `${linkTitle} — E${pad(ep)}`
  }
  return { page: link, name, results: await resolvePage(ctx, link) }
}

/** An episode/movie page url → qualities. */
export async function resolve(ctx, ref) {
  return resolvePage(ctx, ref)
}
