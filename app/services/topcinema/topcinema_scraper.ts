/*
|------------------------------------------------------------------------------
| TopCinema resolver — ISOLATED, self-contained module
|------------------------------------------------------------------------------
|
| The server half of the "second way" of sourcing a title, independent of the
| torrent/Cinemeta path. It takes an episode/movie page url the APP found and
| walks it to direct, downloadable MP4 links on the site's "vidtube.one" file
| host:
|
|   <page>/download/            → the "vidtube.one/d/<id>.html" host link
|   vidtube /d/<id>.html        → quality variants (_x _h _n _l)
|   vidtube /d/<id>_<q>         → the final tokenized CDN .mp4 url
|
| ── why the split ────────────────────────────────────────────────────────────
| Discovery (seasons, episodes, movie pages) happens ON THE PHONE — this
| server's datacenter IP is blocked by topcinema, while the phone's own network
| reaches it fine. Resolution has to happen HERE, because the file host binds
| each CDN link to the IP that asked for it: a link resolved on the phone only
| ever downloads on that phone, and it is this server that fetches the file for
| a `download` room. So the phone finds the page and hands it over; we turn it
| into a link we can actually use.
|
| The CDN links are open (HTTP 206 range, no auth/referer) from the IP they were
| issued to and valid ~24h, so they drop straight into the existing `download`
| room flow. Nothing here imports or mutates any existing service — it is
| intentionally standalone.
|
| ── url safety ───────────────────────────────────────────────────────────────
| The page url arrives from the client, so it is an instruction to make a
| request from inside our network. `assertAllowed` confines it to the
| admin-configured topcinema mirrors before anything is fetched, and the file
| host is pinned by `VIDTUBE_LINK` / `VIDTUBE_HOST`.
*/

import { activeSites, hostAllowerFor } from '#services/scrapers/site_registry'

/** A browser User-Agent — the site 403s the default Node/bot agent. */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const TIMEOUT_MS = 25_000

/** Stable keys the client translates. */
const NOT_FOUND = 'topcinema_not_found'
const UNAVAILABLE = 'topcinema_unavailable'

/** Vidtube quality suffix → human label, best first. */
const QUALITY_ORDER = ['x', 'h', 'n', 'l'] as const
type QualityKey = (typeof QUALITY_ORDER)[number]

/**
 * The file host rotates its subdomain (`vidtube.one` → `down.vidtube.one` → …)
 * just like the catalogue's own mirror, so both patterns match any subdomain.
 */
const VIDTUBE_LINK = /href="(https:\/\/(?:[\w-]+\.)?vidtube\.one\/d\/[^"]+\.html)"/i
const VIDTUBE_PRO_LINK =
  /href="(https:\/\/(?:[\w-]+\.)?vidtube\.one\/d\/[^"]+\.html)"[^>]*class="[^"]*proServer/i
const VIDTUBE_HOST = /^(?:[\w-]+\.)?vidtube\.one$/i

export interface TopCinemaSource {
  /** Vidtube quality key: x=1080p, h=720p, n=480p, l=240p. */
  quality: QualityKey
  /** Full label as shown on vidtube, e.g. `1080p FHD 1904x1024, 799.0 MB`. */
  label: string
  resolution: string | null
  sizeMb: number | null
  /** The direct, tokenized CDN .mp4 url (valid ~24h, bound to our IP). */
  url: string
}

export interface TopCinemaResult {
  page: string
  sources: TopCinemaSource[]
}

/** A site-shaped error carrying the message key the client translates. */
export class TopCinemaError extends Error {}

/** Throws unless [url] belongs to a configured topcinema mirror. */
async function assertAllowed(url: string): Promise<void> {
  const sites = await activeSites('topcinema')
  if (sites.length === 0) throw new TopCinemaError(NOT_FOUND)

  let hostname: string
  try {
    hostname = new URL(url).hostname
  } catch {
    throw new TopCinemaError(NOT_FOUND)
  }
  if (!hostAllowerFor('topcinema', sites)(hostname)) throw new TopCinemaError(NOT_FOUND)
}

/** `https://host/...` → `https://host/` (used as the vidtube referer). */
function originOf(url: string): string {
  return `${new URL(url).origin}/`
}

/**
 * Fetches a url with a browser UA. Returns null on a non-200 (callers treat
 * that as "no page here"); a network-level failure is a different thing
 * entirely — the site is unreachable rather than empty — so it throws.
 */
async function fetchText(url: string, referer?: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    return res.status === 200 ? await res.text() : null
  } catch {
    throw new TopCinemaError(UNAVAILABLE)
  }
}

function clean(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Parses `799.0 MB` / `1.4 GB` out of a vidtube label. */
function sizeMbOf(label: string): number | null {
  const gb = label.match(/([\d.]+)\s*GB/i)
  if (gb) return Number(gb[1]) * 1024
  const mb = label.match(/([\d.]+)\s*MB/i)
  return mb ? Number(mb[1]) : null
}

/**
 * Finds the vidtube `/d/<id>.html` link on an episode/movie download page,
 * preferring the site's recommended "proServer".
 */
async function vidtubeLinkFor(pageUrl: string): Promise<string | null> {
  const dlUrl = pageUrl.endsWith('/') ? `${pageUrl}download/` : `${pageUrl}/download/`
  const body = await fetchText(dlUrl)
  if (!body) return null
  return body.match(VIDTUBE_PRO_LINK)?.[1] ?? body.match(VIDTUBE_LINK)?.[1] ?? null
}

/** Resolves every quality variant of a vidtube `/d/<id>.html` page in parallel. */
async function resolveVidtube(vidtubeHtmlUrl: string, referer: string): Promise<TopCinemaSource[]> {
  const parsed = new URL(vidtubeHtmlUrl)
  if (!VIDTUBE_HOST.test(parsed.hostname)) return []
  const id = vidtubeHtmlUrl.match(/\/d\/([^./]+)\.html/)?.[1]
  if (!id) return []

  const body = await fetchText(vidtubeHtmlUrl, referer)
  if (!body) return []

  const variants = new Map<QualityKey, string>()
  for (const m of body.matchAll(new RegExp(`href="/d/(${id}_([xhnl]))"[^>]*>(.*?)</a>`, 'gs'))) {
    variants.set(m[2] as QualityKey, clean(m[3]))
  }
  if (variants.size === 0) return []

  // Resolve variants against whatever subdomain actually served this page.
  const origin = parsed.origin
  const resolved = await Promise.all(
    QUALITY_ORDER.filter((q) => variants.has(q)).map(async (q) => {
      const label = variants.get(q)!
      try {
        const vb = await fetchText(`${origin}/d/${id}_${q}`, vidtubeHtmlUrl)
        const url = vb?.match(/https?:\/\/[^"'\s]+\.mp4[^"'\s]*/)?.[0]
        if (!url) return null
        return {
          quality: q,
          label,
          resolution: label.match(/(\d{3,4}x\d{3,4})/)?.[1] ?? null,
          sizeMb: sizeMbOf(label),
          url,
        } satisfies TopCinemaSource
      } catch {
        // One dead variant shouldn't cost the viewer the other qualities.
        return null
      }
    })
  )
  return resolved.filter((s): s is TopCinemaSource => s !== null)
}

/**
 * Resolves an episode or movie page url (found by the app) to its downloadable
 * sources, highest quality first.
 */
export async function resolvePage(pageUrl: string): Promise<TopCinemaResult> {
  await assertAllowed(pageUrl)

  const vt = await vidtubeLinkFor(pageUrl)
  if (!vt) throw new TopCinemaError(NOT_FOUND)

  const sources = await resolveVidtube(vt, originOf(pageUrl))
  if (sources.length === 0) throw new TopCinemaError(NOT_FOUND)
  return { page: pageUrl, sources }
}
