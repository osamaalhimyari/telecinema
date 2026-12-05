import { BROWSER_UA, CatalogError, cached, readCapped } from '#services/catalog_http'

/**
 * apibay (The Pirate Bay JSON API) search — the app's TorrentDataSource. The
 * site sends no CORS header, so the website reaches it through this server.
 * Only the fields the source picker needs are returned; the page builds the
 * magnet and groups the results itself, like the app.
 */

const APIBAY = 'https://apibay.org/q.php'
const ZERO_HASH = '0000000000000000000000000000000000000000'
const VIDEO_HINTS = [
  'mkv', 'mp4', 'avi', 'x264', 'x265', 'h264', 'h265', 'hevc', 'xvid',
  'bluray', 'blu-ray', 'brrip', 'bdrip', 'webrip', 'web-dl', 'web dl',
  'hdtv', 'hdrip', 'dvdrip', '2160p', '1080p', '720p', '480p', 'yify', 'yts',
]

export interface TorrentRow {
  name: string
  infoHash: string
  seeders: number
  leechers: number
  size: number
}

/** `tt1234567` or a short free-text query (e.g. `The Boys S01E01`). */
export function validTorrentQuery(q: string): boolean {
  if (/^tt\d{5,10}$/.test(q)) return true
  return q.length >= 2 && q.length <= 120 && !/[\u0000-\u001f]/.test(q)
}

function isVideo(name: string, category: string): boolean {
  if (category.startsWith('2')) return true
  const l = name.toLowerCase()
  return VIDEO_HINTS.some((h) => l.includes(h))
}

export function searchTorrents(q: string): Promise<TorrentRow[]> {
  return cached(`apibay:${q}`, 5 * 60_000, async () => {
    let res: Response
    try {
      res = await fetch(`${APIBAY}?q=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(20_000),
      })
    } catch {
      throw new CatalogError('error_timeout')
    }
    if (res.status !== 200) throw new CatalogError('error_request_failed')
    let body: unknown
    try {
      body = JSON.parse(await readCapped(res))
    } catch {
      throw new CatalogError('error_request_failed')
    }
    if (!Array.isArray(body)) return []
    const out: TorrentRow[] = []
    for (const raw of body) {
      if (!raw || typeof raw !== 'object') continue
      const m = raw as Record<string, unknown>
      const hash = String(m.info_hash ?? '').trim()
      const name = String(m.name ?? '').trim()
      if (!hash || !name || hash === ZERO_HASH || !/^[0-9a-f]{40}$/i.test(hash)) continue
      if (!isVideo(name, String(m.category ?? ''))) continue
      out.push({
        name,
        infoHash: hash,
        seeders: Number(m.seeders) || 0,
        leechers: Number(m.leechers) || 0,
        size: Number(m.size) || 0,
      })
    }
    out.sort((a, b) => b.seeders - a.seeders)
    return out
  })
}
