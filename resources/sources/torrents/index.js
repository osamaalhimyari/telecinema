/*
 * Torrents — apibay (The Pirate Bay JSON API) search.
 *
 * Results are magnets (kind 'magnet'), already classified (quality, season /
 * episode, pack) so the site and the app only display them.
 * Contract: instructions/04-writing-a-source-script.md
 */

export const meta = {
  key: 'torrents',
  name: { en: 'Torrent', ar: 'تورنت' },
  icon: 'magnet',
  supports: ['movie', 'series'],
  hosts: ['apibay.org'],
  kind: 'magnet',
  askName: false,
  preload: true,
}

const APIBAY = 'https://apibay.org/q.php'
const ZERO_HASH = '0000000000000000000000000000000000000000'
const VIDEO_HINTS = [
  'mkv', 'mp4', 'avi', 'x264', 'x265', 'h264', 'h265', 'hevc', 'xvid',
  'bluray', 'blu-ray', 'brrip', 'bdrip', 'webrip', 'web-dl', 'web dl',
  'hdtv', 'hdrip', 'dvdrip', '2160p', '1080p', '720p', '480p', 'yify', 'yts',
]
const TRACKERS = [
  'udp://zer0day.ch:1337/announce',
  'udp://tracker.publictracker.xyz:6969/announce',
  'udp://open.demonii.com:1337/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.wildkat.net:6969/announce',
  'udp://tracker.tryhackx.org:6969/announce',
  'udp://tracker.qu.ax:6969/announce',
  'udp://tracker.opentorrent.top:6969/announce',
  'udp://tracker.ducks.party:1984/announce',
  'udp://tracker.corpscorp.online:80/announce',
  'udp://tracker.bluefrog.pw:2710/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://tracker.auctor.tv:6969/announce',
  'udp://tracker.004430.xyz:1337/announce',
  'udp://tracker-udp.gbitt.info:80/announce',
  'udp://tr4ck3r.duckdns.org:6969/announce',
  'udp://torrents.tmtime.dev:6969/announce',
  'udp://torrentclub.online:54123/announce',
  'udp://t.overflow.biz:6969/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
]
const PACK_HINTS = ['trilogy', 'quadrilogy', 'duology', 'pentalogy', 'anthology', 'saga', 'collection', 'complete',
  'boxset', 'box set', 'box.set', 'ultimate matrix', 'movie collection', 'all movies']

const pad = (n) => String(n).padStart(2, '0')
const qs = (v) => encodeURIComponent(v).replace(/%20/g, '+')

function isVideo(name, category) {
  if (String(category).startsWith('2')) return true
  const l = name.toLowerCase()
  return VIDEO_HINTS.some((h) => l.includes(h))
}
function seasonEpisode(name) {
  const ep = /s(\d{1,2})[ ._-]?[ex](\d{1,2})/i.exec(name)
  if (ep) return { season: parseInt(ep[1], 10), episode: parseInt(ep[2], 10) }
  const s = /\bs(\d{1,2})\b/i.exec(name) || /season[ ._-]?(\d{1,2})/i.exec(name)
  if (s) return { season: parseInt(s[1], 10), episode: null }
  return { season: null, episode: null }
}
function quality(name) {
  const l = name.toLowerCase()
  if (l.includes('2160p') || l.includes('4k') || l.includes('uhd')) return '4K'
  if (l.includes('1080p')) return '1080p'
  if (l.includes('720p')) return '720p'
  if (l.includes('480p')) return '480p'
  return 'SD'
}
function isPack(name) {
  const l = name.toLowerCase()
  return PACK_HINTS.some((h) => l.includes(h)) || /\b\d\s*(?:-|to)\s*\d\b|\b\d+\s*(?:movies?|films?)\b/.test(l)
}
function magnet(hash, name) {
  return 'magnet:?xt=urn:btih:' + hash + '&dn=' + qs(name) + TRACKERS.map((t) => '&tr=' + qs(t)).join('')
}

/** The text sent to apibay: an explicit `q`, "Name S01E02", the IMDb id, or the name. */
function searchText(q) {
  if (q.q) return q.q
  if (q.season != null && q.episode != null) return `${q.name} S${pad(q.season)}E${pad(q.episode)}`
  return q.imdbId || q.name
}

export async function find(ctx, q) {
  const first = await search(ctx, searchText(q))
  if (first.length || q.q || !q.imdbId || !q.name) return first
  // apibay no longer answers IMDb-id searches: retry with the name (+ year for a movie).
  const byName = q.type === 'movie' && q.year && !q.name.includes(q.year) ? `${q.name} ${q.year}` : q.name
  const second = await search(ctx, byName)
  return second.length || byName === q.name ? second : search(ctx, q.name)
}

async function search(ctx, text) {
  const ok = /^tt\d{5,10}$/.test(text) || (text.length >= 2 && text.length <= 120 && !/[\u0000-\u001f]/.test(text))
  if (!ok) ctx.fail('error_request_failed', 422)

  const rows = await ctx.cache('q:' + text, 300, async () => {
    let r
    try {
      r = await ctx.request(`${APIBAY}?q=${encodeURIComponent(text)}`, { headers: { Accept: 'application/json' }, timeout: 20000 })
    } catch (e) {
      ctx.unavailable('error_timeout')
    }
    if (r.status !== 200) ctx.unavailable('error_request_failed')
    let body
    try {
      body = JSON.parse(r.body)
    } catch {
      ctx.unavailable('error_request_failed')
    }
    if (!Array.isArray(body)) return []
    const out = []
    for (const m of body) {
      if (!m || typeof m !== 'object') continue
      const hash = String(m.info_hash ?? '').trim()
      const name = String(m.name ?? '').trim()
      if (!hash || !name || hash === ZERO_HASH || !/^[0-9a-f]{40}$/i.test(hash)) continue
      if (!isVideo(name, m.category ?? '')) continue
      out.push({ name, infoHash: hash, seeders: Number(m.seeders) || 0, leechers: Number(m.leechers) || 0, size: Number(m.size) || 0 })
    }
    out.sort((a, b) => b.seeders - a.seeders)
    return out
  })

  return rows.map((t) => {
    const se = seasonEpisode(t.name)
    const qual = quality(t.name)
    return {
      label: t.name,
      quality: qual,
      size: t.size,
      kind: 'magnet',
      url: magnet(t.infoHash, t.name),
      extra: {
        name: t.name,
        infoHash: t.infoHash,
        seeders: t.seeders,
        leechers: t.leechers,
        size: t.size,
        season: se.season,
        episode: se.episode,
        isPack: isPack(t.name),
      },
    }
  })
}
