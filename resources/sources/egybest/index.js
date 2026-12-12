/*
 * EgyBest ("Cinema") — finds a title in the EgyBest catalogue by name, lists
 * its servers, and resolves a server's embed page to direct mp4 / m3u8 links.
 *
 *   find(name)                    → the movie's servers (each needs resolve)
 *   episodes(name | seasonRef)    → seasons / episodes of a series
 *   resolve({ kind, id, episodeId }) → that episode's servers
 *   resolve({ kind, id, link })   → direct links of one server
 *
 * A server link is only ever fetched when it is in the title's own server
 * list, so a ref sent by a client cannot make the server fetch any url.
 * The Browse pages of the site use the same catalogue (catalog_egybest.ts).
 * Contract: instructions/04-writing-a-source-script.md
 */

export const meta = {
  key: 'egybest',
  name: { en: 'EgyBest', ar: 'EgyBest' },
  icon: 'play',
  supports: ['movie', 'series'],
  // Server embed pages live on many hosts (uqload, vidtube, filemoon…).
  hosts: ['*'],
  askName: true,
}

const BASE = 'https://abcdef.flech.tn/egybestanto/public/api'
const CODE = 'p2lbgWkFrykA4QyUmpHihzmc5BNzIABq'
const HEADERS = {
  'Accept': 'application/json',
  'packagename': 'com.egyappwatch',
  'Authorization': 'Bearer AuHLIRR82MvrdTTeaQKUxdA7mlNuk0WD6NnX2ffpn0wqeMP5zwkCClOHClRIbCFf',
  'User-Agent': 'EasyPlex',
}
const pad = (n) => String(n).padStart(2, '0')
const str = (v) => {
  const s = v === null || v === undefined ? '' : String(v).trim()
  return s || null
}
const int = (v) => {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? '').trim(), 10)
  return Number.isFinite(n) ? Math.trunc(n) : 0
}
const bool = (v) => {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  const s = String(v ?? '').trim().toLowerCase()
  return s === '1' || s === 'true'
}

async function api(ctx, path) {
  return ctx.cache('api:' + path, 300, async () => {
    let r
    try {
      r = await ctx.request(`${BASE}/${path}`, { headers: HEADERS, maxBytes: 4 * 1024 * 1024 })
    } catch {
      ctx.unavailable('cinema_unavailable')
    }
    if (r.status === 404) ctx.fail('cinema_not_found', 404)
    if (r.status !== 200) ctx.unavailable('cinema_unavailable')
    try {
      const body = JSON.parse(r.body)
      return body && typeof body === 'object' ? body : {}
    } catch {
      ctx.unavailable('cinema_unavailable')
    }
  })
}

function servers(videos) {
  if (!Array.isArray(videos)) return []
  const out = []
  for (const v of videos) {
    if (!v || typeof v !== 'object') continue
    const link = str(v.link) ?? str(v.tmp_link) ?? ''
    if (!link || bool(v.drm) || bool(v.youtubelink)) continue
    out.push({ name: str(v.server) ?? 'Server', link, header: str(v.header) ?? '', hls: bool(v.hls) })
  }
  return out
}

const isDirect = (link) => /\.(mp4|m3u8|mkv)/i.test(link)

function qualityLabel(s) {
  const m = s.name.match(/(\d{3,4})\s*[pP]/) ?? s.link.match(/(\d{3,4})\s*[pP]/)
  if (m) return `${m[1]}p`
  if (/\b4k\b/i.test(s.name)) return '4K'
  return null
}

function labelFromUrl(url) {
  const m = url.match(/(\d{3,4})\s*[pP]\b/) ?? url.match(/[_/-](\d{3,4})(?:[._/-]|\.mp4|\.m3u8)/)
  const h = m ? parseInt(m[1], 10) : NaN
  return h >= 144 && h <= 2160 ? `${h}p` : null
}

/** Servers → results the user picks from; each is resolved on demand. */
function serverResults(list, kind, id) {
  return list.map((s) => ({
    label: s.name,
    quality: qualityLabel(s),
    kind: s.hls || /\.m3u8/i.test(s.link) ? 'hls' : 'mp4',
    ref: { kind, id, link: s.link },
    extra: { server: true, isDirect: isDirect(s.link) },
  }))
}

/** Best catalogue match for a name (and type / year when known). */
async function match(ctx, q, wantSeries) {
  const name = q.name.replace(/-/g, ' ').trim()
  const json = await api(ctx, `search/${encodeURIComponent(name)}/${CODE}`)
  const list = (Array.isArray(json.search) ? json.search : Array.isArray(json.data) ? json.data : [])
    .filter((m) => m && typeof m === 'object' && int(m.id))
  if (!list.length) ctx.fail('cinema_not_found', 404)
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, ' ').trim()
  const want = norm(name)
  const isSeries = (m) => /serie|tv/i.test(String(m.type ?? ''))
  const scored = list.map((m, i) => {
    let score = 0
    if (q.imdbId && str(m.imdb_external_id) === q.imdbId) score += 100
    if (isSeries(m) === wantSeries) score += 10
    const t = norm(m.title ?? m.name)
    if (t === want) score += 20
    else if (t.includes(want) || want.includes(t)) score += 5
    return { m, score, i }
  })
  scored.sort((a, b) => b.score - a.score || a.i - b.i)
  const best = scored[0]
  if (best.score < 10) ctx.fail('cinema_not_found', 404)
  return best.m
}

export async function find(ctx, q) {
  const m = await match(ctx, q, false)
  const json = await api(ctx, `media/detail/${int(m.id)}/${CODE}`)
  const list = servers(json.videos)
  if (!list.length) ctx.fail('cinema_no_servers', 404)
  return serverResults(list, 'movie', int(m.id))
}

async function seasonEpisodes(ctx, seasonId) {
  const json = await api(ctx, `series/season/${seasonId}/${CODE}`)
  return (Array.isArray(json.episodes) ? json.episodes : [])
    .filter((e) => e && typeof e === 'object')
    .map((e) => ({
      number: int(e.episode_number ?? e.number),
      title: str(e.name) ?? '',
      ref: { kind: 'season', id: seasonId, episodeId: int(e.id) },
    }))
    .sort((a, b) => a.number - b.number)
}

export async function episodes(ctx, q) {
  if (q.seasonRef && typeof q.seasonRef === 'object') {
    const id = int(q.seasonRef.seasonId)
    if (!id) ctx.fail('cinema_not_found', 404)
    return { season: int(q.seasonRef.number) || null, seasons: [], episodes: await seasonEpisodes(ctx, id) }
  }
  const m = await match(ctx, q, true)
  const show = await api(ctx, `series/show/${int(m.id)}/${CODE}`)
  const seasons = (Array.isArray(show.seasons) ? show.seasons : [])
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({ id: int(s.id), number: int(s.season_number ?? s.number), name: str(s.name) ?? '' }))
    .sort((a, b) => a.number - b.number)
  if (!seasons.length) ctx.fail('cinema_no_episodes', 404)
  const first = seasons[0]
  return {
    season: first.number,
    seasons: seasons.map((s) => ({ number: s.number, title: s.name, ref: { seasonId: s.id, number: s.number } })),
    episodes: await seasonEpisodes(ctx, first.id),
  }
}

/* ---- server → direct links -------------------------------------------------- */

/** Unpacks Dean Edwards' `eval(function(p,a,c,k,e,d)…)` packed JavaScript. */
function unpack(src) {
  const m = src.match(/\}\s*\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\('\|'\)/)
  if (!m) return null
  let payload = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
  const radix = parseInt(m[2], 10) || 0
  let c = parseInt(m[3], 10) || 0
  if (!radix) return null
  const words = m[4].split('|')
  const encode = (n) => (n < radix ? '' : encode(Math.floor(n / radix))) + ((n % radix) > 35 ? String.fromCharCode((n % radix) + 29) : (n % radix).toString(36))
  while (c-- > 0) {
    if (c < words.length && words[c]) {
      const token = encode(c).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const word = words[c]
      payload = payload.replace(new RegExp(`\\b${token}\\b`, 'g'), () => word)
    }
  }
  return payload
}

function extractMedia(s) {
  const out = []
  const add = (u) => {
    if (!u) return
    const url = u.replace(/\\\//g, '/').trim()
    if (url.startsWith('http') && !out.includes(url)) out.push(url)
  }
  for (const m of s.matchAll(/https?:\/\/[^"'\s\\<>]+?\.(?:mp4|m3u8)(?:\?[^"'\s\\<>]*)?/gi)) add(m[0])
  for (const m of s.matchAll(/["']?(?:file|src|source)["']?\s*[:=]\s*["']([^"']+?\.(?:mp4|m3u8)[^"']*)["']/gi)) add(m[1])
  return out
}

async function knownServers(ctx, ref) {
  const id = int(ref.id)
  if (!id) ctx.fail('cinema_resolve_failed', 404)
  if (ref.kind === 'movie') return servers((await api(ctx, `media/detail/${id}/${CODE}`)).videos)
  const json = await api(ctx, `series/season/${id}/${CODE}`)
  const eps = Array.isArray(json.episodes) ? json.episodes : []
  const want = int(ref.episodeId)
  const out = []
  for (const e of eps) if (!want || int(e?.id) === want) out.push(...servers(e?.videos))
  return out
}

export async function resolve(ctx, ref) {
  if (!ref || typeof ref !== 'object') ctx.fail('cinema_resolve_failed', 404)
  const list = await knownServers(ctx, ref)

  // An episode: list its servers.
  if (!ref.link) {
    if (!list.length) ctx.fail('cinema_no_servers', 404)
    return serverResults(list, 'season', int(ref.id))
  }

  const server = list.find((s) => s.link === ref.link)
  if (!server) ctx.fail('cinema_resolve_failed', 404)
  if (isDirect(server.link)) {
    const label = qualityLabel(server) ?? labelFromUrl(server.link) ?? 'SD'
    return [{ label, quality: label, kind: /\.m3u8/i.test(server.link) ? 'hls' : 'mp4', url: server.link, extra: { isHls: /\.m3u8/i.test(server.link) } }]
  }

  let body = null
  try {
    body = await ctx.text(server.link, { headers: { Accept: '*/*', ...(server.header ? { Referer: server.header } : {}) } })
  } catch {}
  if (!body) ctx.fail('cinema_resolve_failed', 404)
  let urls = extractMedia(body)
  if (!urls.length) {
    const unpacked = unpack(body)
    if (unpacked) urls = extractMedia(unpacked)
  }
  const ordered = [...urls.filter((u) => /\.mp4/i.test(u)), ...urls.filter((u) => !/\.mp4/i.test(u) && /\.m3u8/i.test(u))]
  const byLabel = new Map()
  for (const url of ordered) {
    const label = labelFromUrl(url) ?? qualityLabel(server) ?? 'Auto'
    if (!byLabel.has(label)) {
      const hls = /\.m3u8/i.test(url)
      byLabel.set(label, { label, quality: label, kind: hls ? 'hls' : 'mp4', url, headers: server.header ? { Referer: server.header } : null, extra: { isHls: hls } })
    }
  }
  if (!byLabel.size) ctx.fail('cinema_resolve_failed', 404)
  return [...byLabel.values()]
}
