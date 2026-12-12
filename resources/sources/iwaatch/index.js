/*
 * iwaatch — direct movie links (mp4 / HLS), resolved on the server
 * (iwaatch is reachable from the server but geo-blocked for many viewers).
 * Movies only. Contract: instructions/04-writing-a-source-script.md
 */

export const meta = {
  key: 'iwaatch',
  name: { en: 'Direct link', ar: 'رابط مباشر' },
  icon: 'link',
  supports: ['movie'],
  // The player can sit in an iframe on another host and /download/ redirects
  // to a file host, so any public host is allowed (private addresses never are).
  hosts: ['*'],
  sites: ['https://iwaatch.com'],
  askName: true,
}

function unescapeUrls(s) {
  return s.replace(/\\u002f/gi, '/').replace(/\\u0026/gi, '&').replace(/\\\//g, '/')
}

function mediaUrls(html) {
  const text = unescapeUrls(html)
  const out = new Map()
  for (const m of text.matchAll(/https?:\/\/[^\s"'`<>\\)]+\.m3u8(?:\?[^\s"'`<>\\)]*)?/gi)) out.set(m[0], 'hls')
  for (const m of text.matchAll(/https?:\/\/[^\s"'`<>\\)]+\.mp4(?:\?[^\s"'`<>\\)]*)?/gi)) out.set(m[0], 'mp4')
  return out
}

function subtitleUrl(html) {
  const text = unescapeUrls(html)
  return text.match(/https?:\/\/[^\s"'`<>\\)]+\.(?:vtt|srt)(?:\?[^\s"'`<>\\)]*)?/i)?.[0] ?? null
}

function qualityOf(url) {
  const m = url.match(/(2160|1440|1080|720|480|360)\s*p?\b/i)
  if (m) return `${m[1]}p`
  if (/\b4k\b/i.test(url)) return '2160p'
  return 'auto'
}

const QUALITY_ORDER = ['2160p', '1440p', '1080p', '720p', '480p', '360p', 'auto']

function source(url, kind, subtitle, page) {
  const quality = qualityOf(url)
  return {
    label: kind === 'hls' ? `${quality} · HLS` : quality,
    quality,
    kind,
    url,
    subtitle,
    extra: { page, resolution: null },
  }
}

function build(urls, subtitle, page) {
  const list = [...urls.entries()].map(([url, kind]) => source(url, kind, subtitle, page))
  list.sort((a, b) => {
    const d = QUALITY_ORDER.indexOf(a.quality) - QUALITY_ORDER.indexOf(b.quality)
    return d || (a.kind === 'mp4' ? 0 : 1) - (b.kind === 'mp4' ? 0 : 1)
  })
  return list
}

async function get(ctx, url, referer) {
  try {
    const r = await ctx.request(url, { headers: referer ? { Referer: referer } : {} })
    return r
  } catch (e) {
    return { status: 0, body: '', url, headers: {} }
  }
}

async function fromPage(ctx, base, url) {
  const r = await get(ctx, url, `${base}/`)
  if (r.status !== 200 || !r.body) return []
  let urls = mediaUrls(r.body)
  if (urls.size === 0) {
    const iframe = unescapeUrls(r.body).match(/<iframe[^>]+src=["']([^"']+)["']/i)?.[1]
    if (iframe) {
      const abs = iframe.startsWith('http') ? iframe : iframe.startsWith('//') ? `https:${iframe}` : `${base}${iframe.startsWith('/') ? '' : '/'}${iframe}`
      const f = await get(ctx, abs, url)
      if (f.status === 200) urls = mediaUrls(f.body)
    }
  }
  return build(urls, subtitleUrl(r.body), url)
}

async function fromDownload(ctx, base, slug) {
  try {
    const r = await ctx.request(`${base}/download/${slug}`, { headers: { Referer: `${base}/movie/${slug}` }, readBody: false })
    const type = r.headers['content-type'] ?? ''
    if (/\.(mp4|m3u8)(\?|$)/i.test(r.url) || /^video\//i.test(type)) {
      const kind = /\.m3u8/i.test(r.url) ? 'hls' : 'mp4'
      return source(r.url, kind, null, `${base}/download/${slug}`)
    }
  } catch {}
  return null
}

async function slugViaExplore(ctx, base, slug) {
  const r = await get(ctx, `${base}/explore`)
  if (!r.body) return null
  const tokens = slug.split('-').filter((t) => t.length > 1 && !/^\d{4}$/.test(t))
  if (!tokens.length) return null
  const candidates = new Set()
  for (const m of unescapeUrls(r.body).matchAll(/\/movie\/([a-z0-9-]+)/gi)) candidates.add(m[1])
  let best = null
  let bestScore = 0
  for (const c of candidates) {
    const score = tokens.filter((t) => c.includes(t)).length
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }
  return best && bestScore >= Math.ceil(tokens.length / 2) ? best : null
}

/** A movie by its (editable) name → direct sources, best quality first. */
export async function find(ctx, q) {
  const base = ctx.site() || 'https://iwaatch.com'
  const slug = ctx.slug(q.name)
  if (!slug) ctx.fail('iwaatch_not_found', 404)

  const tried = new Set()
  const attempt = async (s) => {
    if (tried.has(s)) return null
    tried.add(s)
    const view = `${base}/view/${s}`
    const direct = await fromPage(ctx, base, view)
    if (direct.length) return direct

    const info = await get(ctx, `${base}/movie/${s}`)
    if (info.status === 200) {
      const linked = info.body.match(/\/view\/([a-z0-9-]+)/i)?.[1]
      if (linked && linked !== s) {
        const viaLink = await fromPage(ctx, base, `${base}/view/${linked}`)
        if (viaLink.length) return viaLink
      }
      const onInfo = mediaUrls(info.body)
      if (onInfo.size) return build(onInfo, subtitleUrl(info.body), `${base}/movie/${s}`)
    }
    const dl = await fromDownload(ctx, base, s)
    return dl ? [dl] : null
  }

  const hit = await attempt(slug)
  if (hit) return hit
  const other = await slugViaExplore(ctx, base, slug)
  if (other) {
    const viaExplore = await attempt(other)
    if (viaExplore) return viaExplore
  }
  ctx.fail('iwaatch_not_found', 404)
}
