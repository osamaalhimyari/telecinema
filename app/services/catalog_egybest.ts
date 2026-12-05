import { BROWSER_UA, CatalogError, cached, readCapped } from '#services/catalog_http'

/*
|--------------------------------------------------------------------------
| EgyBest ("Cinema") catalogue + server resolver for the website
|--------------------------------------------------------------------------
|
| Port of the app's `features/cinema/data` (CinemaApi, CinemaResolver,
| PackedJs, the entities' JSON parsing). The app calls the provider straight
| from the phone; a browser cannot — the provider's CORS preflight does not
| allow its `packagename` header and a page cannot set its User-Agent — so the
| website asks this server. The provider credentials stay here.
|
| Resolving a server (embed page → direct .mp4/.m3u8) also runs here: a
| browser cannot read a cross-origin embed page. Only a link that this server
| itself finds in the title's (or season's) `videos[]` is ever fetched, so the
| route cannot be used to reach arbitrary urls.
*/

const BASE = 'https://abcdef.flech.tn/egybestanto/public/api'
const CODE = 'p2lbgWkFrykA4QyUmpHihzmc5BNzIABq'
const HEADERS = {
  'Accept': 'application/json',
  'packagename': 'com.egyappwatch',
  'Authorization': 'Bearer AuHLIRR82MvrdTTeaQKUxdA7mlNuk0WD6NnX2ffpn0wqeMP5zwkCClOHClRIbCFf',
  'User-Agent': 'EasyPlex',
}

/* ---- JSON coercion (cinema_json.dart) ------------------------------------ */

const str = (v: unknown): string | null => {
  const s = v === null || v === undefined ? '' : String(v).trim()
  return s ? s : null
}
const int = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? '').trim(), 10)
  return Number.isFinite(n) ? Math.trunc(n) : 0
}
const bool = (v: unknown): boolean => {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  const s = String(v ?? '').trim().toLowerCase()
  return s === '1' || s === 'true'
}
const rating = (v: unknown): string | null => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''))
  if (!Number.isFinite(n) || n <= 0) return null
  const s = n.toFixed(1)
  return s.endsWith('.0') ? s.slice(0, -2) : s
}
const httpsImage = (url: string | null): string | null =>
  !url ? null : url.startsWith('http://') ? `https://${url.slice(7)}` : url

function genres(list: unknown, genreslist?: unknown): string[] {
  const out: string[] = []
  const add = (g: unknown) => {
    const s = str(g)
    if (s && !out.includes(s)) out.push(s)
  }
  if (Array.isArray(genreslist)) genreslist.forEach(add)
  if (Array.isArray(list)) {
    for (const g of list) add(g && typeof g === 'object' ? (g as any).name : g)
  }
  return out
}

/* ---- Entities ----------------------------------------------------------- */

export interface CinemaItem {
  id: number
  title: string
  type: string
  poster: string | null
  rating: string | null
  subtitle: string | null
  imdbId: string | null
  genres: string[]
}

interface RawServer {
  name: string
  link: string
  header: string
  hls: boolean
  supportedHosts: boolean
  youtubeLink: boolean
}

export interface CinemaServer {
  name: string
  link: string
  hls: boolean
  supportedHosts: boolean
  isDirect: boolean
  qualityLabel: string | null
}

function item(m: any): CinemaItem {
  return {
    id: int(m.id),
    title: str(m.title ?? m.name) ?? '',
    type: (str(m.type) ?? 'movie').toLowerCase(),
    poster: httpsImage(str(m.poster_path ?? m.poster)),
    rating: rating(m.vote_average),
    subtitle: str(m.subtitle),
    imdbId: str(m.imdb_external_id),
    genres: genres(m.genres, m.genreslist),
  }
}

function items(data: unknown): CinemaItem[] {
  if (!Array.isArray(data)) return []
  return data
    .filter((m) => m && typeof m === 'object')
    .map(item)
    .filter((i) => i.id !== 0 && i.title)
}

function rawServers(videos: unknown): RawServer[] {
  if (!Array.isArray(videos)) return []
  const out: RawServer[] = []
  for (const v of videos) {
    if (!v || typeof v !== 'object') continue
    const link = str((v as any).link) ?? str((v as any).tmp_link) ?? ''
    if (!link || bool((v as any).drm)) continue
    out.push({
      name: str((v as any).server) ?? 'Server',
      link,
      header: str((v as any).header) ?? '',
      hls: bool((v as any).hls),
      supportedHosts: bool((v as any).supported_hosts),
      youtubeLink: bool((v as any).youtubelink),
    })
  }
  return out
}

const isDirect = (link: string) => /\.(mp4|m3u8|mkv)/i.test(link)

function qualityLabel(s: { name: string; link: string }): string | null {
  const m = s.name.match(/(\d{3,4})\s*[pP]/) ?? s.link.match(/(\d{3,4})\s*[pP]/)
  if (m) return `${m[1]}p`
  if (/\b4k\b/i.test(s.name)) return '4K'
  return null
}

function publicServer(s: RawServer): CinemaServer {
  return {
    name: s.name,
    link: s.link,
    hls: s.hls,
    supportedHosts: s.supportedHosts,
    isDirect: isDirect(s.link),
    qualityLabel: qualityLabel(s),
  }
}

function runtimeOf(minutes: unknown): string | null {
  const n = int(minutes)
  if (n <= 0) return null
  const h = Math.floor(n / 60)
  const m = n % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

const yearOf = (d: unknown): string | null => {
  const s = str(d)
  return s && s.length >= 4 ? s.slice(0, 4) : null
}

/* ---- HTTP --------------------------------------------------------------- */

async function getJson(path: string): Promise<any> {
  return cached(`egy:${path}`, 5 * 60_000, async () => {
    let res: Response
    try {
      res = await fetch(`${BASE}/${path}`, { headers: HEADERS, signal: AbortSignal.timeout(25_000) })
    } catch {
      throw new CatalogError('cinema_unavailable')
    }
    if (res.status === 404) throw new CatalogError('error_not_found', 404)
    if (res.status !== 200) throw new CatalogError('cinema_unavailable')
    try {
      const body = JSON.parse(await readCapped(res))
      return body && typeof body === 'object' ? body : {}
    } catch {
      throw new CatalogError('cinema_unavailable')
    }
  })
}

/* ---- API (cinema_api.dart) ---------------------------------------------- */

export async function cinemaCatalog(listing: 'movies' | 'series', page: number) {
  const json = await getJson(`${listing}/byviews/${CODE}?page=${page}`)
  const list = items(json.data)
  const current = int(json.current_page) || page
  const last = json.last_page === undefined || json.last_page === null ? null : int(json.last_page)
  return { items: list, hasMore: last !== null ? current < last : list.length > 0 }
}

export async function cinemaSearch(query: string) {
  const json = await getJson(`search/${encodeURIComponent(query.trim())}/${CODE}`)
  return items(json.search ?? json.data)
}

async function movieRaw(id: number) {
  const json = await getJson(`media/detail/${id}/${CODE}`)
  if (int(json.id) === 0) throw new CatalogError('error_not_found', 404)
  return json
}

async function seasonRaw(seasonId: number) {
  const json = await getJson(`series/season/${seasonId}/${CODE}`)
  return Array.isArray(json.episodes) ? json.episodes : []
}

export async function cinemaMovie(id: number) {
  const j = await movieRaw(id)
  return {
    id: int(j.id),
    title: str(j.title ?? j.name) ?? '',
    type: 'movie',
    poster: httpsImage(str(j.poster_path)),
    background: httpsImage(str(j.backdrop_path)),
    overview: str(j.overview),
    rating: rating(j.vote_average),
    year: yearOf(j.release_date),
    runtime: runtimeOf(j.runtime),
    imdbId: str(j.imdb_external_id),
    genres: genres(j.genres, j.genreslist),
    servers: rawServers(j.videos).map(publicServer),
    seasons: [],
  }
}

export async function cinemaSeries(id: number) {
  const j = await getJson(`series/show/${id}/${CODE}`)
  if (int(j.id) === 0) throw new CatalogError('error_not_found', 404)
  const seasons = (Array.isArray(j.seasons) ? j.seasons : [])
    .filter((s: unknown) => s && typeof s === 'object')
    .map((s: any) => ({ id: int(s.id), number: int(s.season_number ?? s.number), name: str(s.name) ?? '' }))
    .sort((a: any, b: any) => a.number - b.number)
  return {
    id: int(j.id),
    title: str(j.name ?? j.title) ?? '',
    type: 'series',
    poster: httpsImage(str(j.poster_path)),
    background: httpsImage(str(j.backdrop_path)),
    overview: str(j.overview),
    rating: rating(j.vote_average),
    year: yearOf(j.first_air_date),
    runtime: null,
    imdbId: str(j.imdb_external_id),
    genres: genres(j.genres, j.genreslist),
    servers: [],
    seasons,
  }
}

export async function cinemaSeason(seasonId: number) {
  const eps = await seasonRaw(seasonId)
  return eps
    .filter((e: unknown) => e && typeof e === 'object')
    .map((e: any) => ({
      id: int(e.id),
      number: int(e.episode_number ?? e.number),
      name: str(e.name) ?? '',
      imdbId: str(e.imdb_external_id),
      servers: rawServers(e.videos).map(publicServer),
    }))
    .sort((a: any, b: any) => a.number - b.number)
}

/* ---- Resolver (cinema_resolver.dart + packed_js.dart) -------------------- */

export interface CinemaStream {
  url: string
  qualityLabel: string
  isHls: boolean
}

/** Unpacks Dean Edwards' `eval(function(p,a,c,k,e,d)…)` packed JavaScript. */
function unpack(src: string): string | null {
  const m = src.match(
    /\}\s*\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\('\|'\)/
  )
  if (!m) return null
  let payload = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
  const radix = Number.parseInt(m[2], 10) || 0
  let c = Number.parseInt(m[3], 10) || 0
  if (!radix) return null
  const words = m[4].split('|')
  const encode = (n: number): string => {
    const prefix = n < radix ? '' : encode(Math.floor(n / radix))
    const rem = n % radix
    return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36))
  }
  while (c-- > 0) {
    if (c < words.length && words[c]) {
      const token = encode(c).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const word = words[c]
      payload = payload.replace(new RegExp(`\\b${token}\\b`, 'g'), () => word)
    }
  }
  return payload
}

function extractMedia(s: string): string[] {
  const out: string[] = []
  const add = (u?: string) => {
    if (!u) return
    const url = u.replace(/\\\//g, '/').trim()
    if (url.startsWith('http') && !out.includes(url)) out.push(url)
  }
  for (const m of s.matchAll(/https?:\/\/[^"'\s\\<>]+?\.(?:mp4|m3u8)(?:\?[^"'\s\\<>]*)?/gi)) add(m[0])
  for (const m of s.matchAll(/["']?(?:file|src|source)["']?\s*[:=]\s*["']([^"']+?\.(?:mp4|m3u8)[^"']*)["']/gi)) add(m[1])
  return out
}

function labelFromUrl(url: string): string | null {
  const m = url.match(/(\d{3,4})\s*[pP]\b/) ?? url.match(/[_/-](\d{3,4})(?:[._/-]|\.mp4|\.m3u8)/)
  const h = m ? Number.parseInt(m[1], 10) : NaN
  return h >= 144 && h <= 2160 ? `${h}p` : null
}

async function fetchEmbed(url: string, referer: string): Promise<string | null> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  try {
    const res = await fetch(u, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept': '*/*', ...(referer ? { Referer: referer } : {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(25_000),
    })
    return res.status === 200 ? await readCapped(res, 3 * 1024 * 1024) : null
  } catch {
    return null
  }
}

/**
 * Resolves the server whose link is [link] — looked up in the movie's or the
 * season's own `videos[]`, never taken from the caller as a url to fetch.
 */
export async function cinemaResolve(kind: 'movie' | 'season', id: number, link: string): Promise<CinemaStream[]> {
  let servers: RawServer[] = []
  if (kind === 'movie') {
    servers = rawServers((await movieRaw(id)).videos)
  } else {
    for (const e of await seasonRaw(id)) servers.push(...rawServers((e as any)?.videos))
  }
  const server = servers.find((s) => s.link === link)
  if (!server || server.youtubeLink) throw new CatalogError('cinema_resolve_failed', 404)

  if (isDirect(server.link)) {
    return [
      {
        url: server.link,
        qualityLabel: qualityLabel(server) ?? labelFromUrl(server.link) ?? 'SD',
        isHls: server.link.toLowerCase().includes('.m3u8'),
      },
    ]
  }

  const body = await fetchEmbed(server.link, server.header)
  if (!body) throw new CatalogError('cinema_resolve_failed', 404)
  let urls = extractMedia(body)
  if (!urls.length) {
    const unpacked = unpack(body)
    if (unpacked) urls = extractMedia(unpacked)
  }
  const ordered = [
    ...urls.filter((u) => u.toLowerCase().includes('.mp4')),
    ...urls.filter((u) => !u.toLowerCase().includes('.mp4') && u.toLowerCase().includes('.m3u8')),
  ]
  const byLabel = new Map<string, CinemaStream>()
  for (const url of ordered) {
    const label = labelFromUrl(url) ?? qualityLabel(server) ?? 'Auto'
    if (!byLabel.has(label)) byLabel.set(label, { url, qualityLabel: label, isHls: url.toLowerCase().includes('.m3u8') })
  }
  if (!byLabel.size) throw new CatalogError('cinema_resolve_failed', 404)
  return [...byLabel.values()]
}
