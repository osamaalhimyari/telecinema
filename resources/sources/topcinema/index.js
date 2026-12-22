/*
 * TopCinema — Arabic catalogue with direct MP4 downloads on its "vidtube" file host.
 *
 *   movie   : find(name, year)   → guesses + site search → page → qualities
 *   series  : episodes(name)     → seasons + episodes (page urls as refs)
 *             episodes(seasonRef)→ another season's episodes
 *             resolve(page url)  → qualities
 *   a pasted page link works in both find and episodes.
 *
 * Which title is meant: the site's search lists every title with the words
 * (dune → Dune Part Three 2026, Dune Part Two 2024, Dune 2021), so a page is
 * used without asking only when it is the certain one — the same title and
 * the same year, or the only page with exactly that title (see rankPages).
 * Not sure + q.choose: find returns the candidates as results with a `ref`
 * (the page url) and no `url`; episodes returns `{ candidates: [{ title, ref }] }`
 * and the caller asks again with `seasonRef: ref`. Not sure without q.choose
 * (older apps): the best candidate is used.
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

/* ---- which title is meant --------------------------------------------------- */

const YEAR_TAIL = /^(.+)-((?:19|20)\d\d)$/
const MAX_CANDIDATES = 20
/** How many candidates are tried in turn when the caller cannot show a choice. */
const MAX_BLIND_TRIES = 4

/**
 * A decoded page url → what it is, or null for anything that is not a title page:
 *   { kind: 'movie' | 'series', slug, ord (season ordinal | null), episode (bool) }
 *   فيلم-<slug>-مترجم[-اون-لاين] · مسلسل-<slug>[-الموسم-<ord>][-الحلقة-<n>]-مترجم
 */
export function parsePage(dec) {
  const seg = String(dec).split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? ''
  const film = seg.match(/^فيلم-(.+?)-مترجم/)
  if (film) return seg.includes('الحلقة') ? null : { kind: 'movie', slug: film[1].toLowerCase(), ord: null, episode: false }
  const show = seg.match(/^مسلسل-(.+?)-(?:الموسم|الحلقة|مترجم)/)
  if (!show) return null
  return {
    kind: 'series',
    slug: show[1].toLowerCase(),
    ord: seg.match(/-الموسم-(.+?)-(?:الحلقة|مترجم)/)?.[1] ?? null,
    episode: seg.includes('الحلقة'),
  }
}

/** The ways to read a slug: as it is, and with a trailing year taken off (blade-runner-2049 is both). */
function readings(slug) {
  const m = slug.match(YEAR_TAIL)
  return m ? [{ title: slug, year: null }, { title: m[1], year: m[2] }] : [{ title: slug, year: null }]
}

/** Same title; an Arabic name in front of it is allowed (فخ-الفئران-mousetrap = mousetrap). */
function sameTitle(have, want) {
  if (have === want) return true
  return have.endsWith(`-${want}`) && !/[a-z0-9]/.test(have.slice(0, -want.length - 1))
}

/** dune-part-two → "Dune Part Two". */
const titleCase = (slug) =>
  slug
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')

/**
 * Decides which of the pages found is the wanted title.
 *
 *   pages  [{ raw, dec }] in the order found (existing guesses first, then the search)
 *   kind   'movie' | 'series'
 *   want   the name's slug, `year` a 4-digit string or null
 *
 * Returns { certain, list }: `list` is every related title, best first (exact
 * title, then closest year, then the order found), each
 * { slug, title (label), year, exact, fit, urls (page links found), ords }.
 * `certain` is the one to use without asking, or null:
 *   - the exact title with the wanted year, or
 *   - the only page with the exact title, when its year does not differ from
 *     the wanted one. Without a wanted year, a page that has a year is taken
 *     only when it is the only related title (dune alone → Dune 2021; next
 *     to Dune Part Two 2024 → not sure).
 * A related title only shares the words (dune → dune-part-two-2024); pages
 * without all the wanted words are dropped (the site answers an unmatched
 * search with its homepage).
 */
export function rankPages(pages, kind, want, year) {
  const wantYear = /^(?:19|20)\d\d$/.test(String(year ?? '')) ? String(year) : null
  const wanted = wantYear
    ? [{ title: want, year: wantYear }, ...(want.endsWith(`-${wantYear}`) ? [{ title: want.slice(0, -5), year: wantYear }] : [])]
    : readings(want)
  const wantWords = wanted[wanted.length - 1].title.split('-').filter(Boolean)

  const groups = new Map()
  for (const p of pages) {
    const page = parsePage(p.dec)
    if (!page || page.kind !== kind) continue
    let g = groups.get(page.slug)
    if (!g) {
      // fit: 3 exact title + same year, 2 exact title (a year unknown), 1 exact title + another year, 0 related.
      let fit = -1
      let shown = null
      for (const have of readings(page.slug)) {
        for (const w of wanted) {
          if (!sameTitle(have.title, w.title)) continue
          const f = w.year && have.year ? (w.year === have.year ? 3 : 1) : 2
          if (f > fit) {
            fit = f
            shown = have
          }
        }
      }
      if (fit < 0) {
        const words = page.slug.split('-')
        if (!wantWords.length || !wantWords.every((w) => words.includes(w))) continue
        fit = 0
      }
      shown ??= readings(page.slug).pop()
      g = {
        slug: page.slug,
        title: titleCase(shown.title) + (shown.year ? ` (${shown.year})` : ''),
        year: shown.year,
        exact: fit > 0,
        fit,
        urls: [],
        ords: [],
        order: groups.size,
      }
      groups.set(page.slug, g)
    }
    if (page.episode) {
      if (page.ord && !g.ords.includes(page.ord)) g.ords.push(page.ord)
    } else if (!g.urls.includes(p.raw)) g.urls.push(p.raw)
    g.origin ??= p.raw.match(/^https?:\/\/[^/]+/)?.[0] ?? null
  }

  const far = (g) => (wantYear && g.year ? Math.abs(Number(g.year) - Number(wantYear)) : wantYear ? 1000 : 0)
  const list = [...groups.values()].sort((a, b) => Number(b.exact) - Number(a.exact) || far(a) - far(b) || a.order - b.order)
  const exact = list.filter((g) => g.exact)
  const same = exact.filter((g) => g.fit === 3)
  let certain = null
  if (same.length === 1) certain = same[0]
  else if (!same.length && exact.length === 1 && exact[0].fit === 2) {
    // No year was asked for and the page has one: nothing confirms it, so it
    // is taken only when no other title shares the words (a sequel, a remake).
    const unconfirmed = !wantYear && exact[0].year && list.length > 1
    if (!unconfirmed) certain = exact[0]
  }
  return { certain, list: list.slice(0, MAX_CANDIDATES) }
}

/** The site's search for a name: { links, error }. It never rejects: a guess may still find the title when the search is down. */
function search(ctx, base, slug) {
  return get(ctx, `${base}/?s=${encodeURIComponent(slug.replace(/-/g, ' '))}`).then(
    (html) => ({ links: html ? links(ctx, html) : [], error: null }),
    (error) => ({ links: [], error })
  )
}

/** The pages to open for a series found in the search: its own page links, else built from its episodes' seasons. */
function seriesUrls(g, base) {
  const at = g.origin ?? base
  const page = (tail) => `${at}/series/${encodeURIComponent(`مسلسل-${g.slug}-${tail}`)}/`
  const ords = [...g.ords].sort((a, b) => ORDINALS.indexOf(a) - ORDINALS.indexOf(b))
  const built = g.ords.length ? [...ords.map((o) => page(`الموسم-${o}-مترجم`)), page('الموسم-الاول-مترجم'), page('مترجم')] : [page('مترجم'), page('الموسم-الاول-مترجم')]
  return [...new Set([...g.urls, ...built])]
}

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

async function seriesByName(ctx, name, year, choose) {
  const base = ctx.site()
  if (!base) ctx.fail(NOT_FOUND, 404)
  const slug = nameSlug(name)
  // The search always runs: only it shows whether another show has the same name.
  const searchP = search(ctx, base, slug)

  const pages = []
  let guessed = null
  for (const url of [
    `${base}/series/${encodeURIComponent(`مسلسل-${slug}-الموسم-الاول-مترجم`)}/`,
    `${base}/series/${encodeURIComponent(`مسلسل-${slug}-مترجم`)}/`,
  ]) {
    const html = await get(ctx, url)
    if (html && looksLikeSeries(ctx, html, slug)) {
      guessed = parseSeries(ctx, url, html)
      if (guessed) {
        pages.push({ raw: url, dec: ctx.decode(url) })
        break
      }
    }
  }
  const searched = await searchP
  pages.push(...searched.links)

  const { certain, list } = rankPages(pages, 'series', slug, year)
  if (!list.length && searched.error) throw searched.error
  if (!list.length) ctx.fail(NOT_FOUND, 404)
  if (!certain && choose) return { candidates: list.map((g) => ({ title: g.title, ref: seriesUrls(g, base)[0] })) }

  for (const g of certain ? [certain] : list.slice(0, MAX_BLIND_TRIES)) {
    if (guessed && g.slug === slug) return guessed
    for (const url of seriesUrls(g, base)) {
      const html = await get(ctx, url)
      const parsed = html ? parseSeries(ctx, url, html) : null
      if (parsed) return parsed
    }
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

/**
 * The movie pages for a name: { certain, pages (to resolve in turn), list (the candidates) }.
 * Not certain → `pages` are the best candidates, for a caller that cannot show a choice.
 */
async function moviePages(ctx, name, year) {
  const base = ctx.site()
  if (!base) ctx.fail(NOT_FOUND, 404)
  const slug = nameSlug(name)
  const y = /^\d{4}$/.test(year ?? '') && !slug.endsWith(`-${year}`) ? year : null

  const searchP = search(ctx, base, slug)

  const guesses = [
    y ? `فيلم-${slug}-${y}-مترجم-اون-لاين` : null,
    `فيلم-${slug}-مترجم-اون-لاين`,
    y ? `فيلم-${slug}-${y}-مترجم` : null,
    `فيلم-${slug}-مترجم`,
  ]
    .filter(Boolean)
    .map((g) => `${base}/${encodeURIComponent(g)}/`)
  const exists = await Promise.all(guesses.map((u) => get(ctx, u).then((h) => !!h).catch(() => false)))

  // A guess that exists is a candidate like any search hit.
  const found = guesses.filter((_, i) => exists[i]).map((u) => ({ raw: u, dec: ctx.decode(u) }))
  const searched = await searchP
  const { certain, list } = rankPages([...found, ...searched.links], 'movie', slug, year)
  if (!list.length && searched.error) throw searched.error
  if (!list.length) return { certain: true, pages: [guesses[guesses.length - 1]], list }
  if (!certain) return { certain: false, pages: list.slice(0, MAX_BLIND_TRIES).map((g) => g.urls[0]), list }
  // The certain page, then the other pages with exactly this title and no year to tell them apart.
  const others = list.filter((g) => g !== certain && g.fit === 2).flatMap((g) => g.urls)
  return { certain: true, pages: [...certain.urls, ...others], list }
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

/** Movie: the editable name (or a pasted page link) → qualities, or the films to choose from (see the header). */
export async function find(ctx, q) {
  const link = asLink(ctx, q.link || q.name)
  if (link) return resolvePage(ctx, link)
  const found = await moviePages(ctx, q.name, q.year)
  // Not sure which film: the caller shows these and sends the picked `ref` to resolve().
  if (!found.certain && q.choose) {
    return found.list.map((g) => ({ label: g.title, ref: g.urls[0], extra: { choice: true, year: g.year } }))
  }
  for (const p of found.pages) {
    try {
      return await resolvePage(ctx, p)
    } catch (e) {
      if (e && e.key === NOT_FOUND) continue
      throw e
    }
  }
  ctx.fail(NOT_FOUND, 404)
}

/** Series: seasons + episodes by name, by season ref, or from a pasted link; or the shows to choose from. */
export async function episodes(ctx, q) {
  if (q.seasonRef) return seasonPage(ctx, q.seasonRef)
  const link = asLink(ctx, q.link || q.name)
  if (!link) return seriesByName(ctx, q.name, q.year, q.choose === true)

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
