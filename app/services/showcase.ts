/**
 * The moving posters on the sign-in screens (website and app): the most
 * popular movies and series right now, from the public Cinemeta catalogue.
 *
 * Only a name and a poster leave this file. The list is kept in memory for
 * six hours; when Cinemeta cannot be reached the last good list is served, and
 * with none at all the screens simply show no posters.
 */

const CINEMETA = 'https://v3-cinemeta.strem.io'
const TTL_MS = 6 * 60 * 60 * 1000
const RETRY_MS = 5 * 60 * 1000
const PER_TYPE = 42
const TIMEOUT_MS = 8000

export interface ShowcaseItem {
  name: string
  poster: string
  type: 'movie' | 'series'
}

let cached: ShowcaseItem[] = []
let goodUntil = 0
let loading: Promise<ShowcaseItem[]> | null = null

/** One popular list, shaped and checked; empty when it cannot be read. */
async function top(type: 'movie' | 'series'): Promise<ShowcaseItem[]> {
  const res = await fetch(`${CINEMETA}/catalog/${type}/top.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`cinemeta ${res.status}`)
  const json = (await res.json()) as { metas?: unknown }
  const out: ShowcaseItem[] = []
  for (const m of Array.isArray(json.metas) ? json.metas : []) {
    const name = typeof m?.name === 'string' ? m.name.trim().slice(0, 120) : ''
    const poster = typeof m?.poster === 'string' ? m.poster : ''
    if (!name || !/^https:\/\/[^\s"'<>]+$/.test(poster)) continue
    out.push({ name, poster, type })
    if (out.length >= PER_TYPE) break
  }
  return out
}

/** Movies and series one after the other, so a row never shows only one kind. */
function mixed(movies: ShowcaseItem[], series: ShowcaseItem[]): ShowcaseItem[] {
  const out: ShowcaseItem[] = []
  for (let i = 0; i < Math.max(movies.length, series.length); i++) {
    if (movies[i]) out.push(movies[i])
    if (series[i]) out.push(series[i])
  }
  return out
}

export async function showcaseItems(now = Date.now()): Promise<ShowcaseItem[]> {
  if (now < goodUntil) return cached
  loading ??= (async () => {
    try {
      const [movies, series] = await Promise.all([top('movie'), top('series')])
      const list = mixed(movies, series)
      if (!list.length) throw new Error('empty')
      cached = list
      goodUntil = Date.now() + TTL_MS
    } catch {
      // Keep what we had and try again in a few minutes.
      goodUntil = Date.now() + RETRY_MS
    } finally {
      loading = null
    }
    return cached
  })()
  return loading
}

/** For tests: forget the stored list. */
export function resetShowcase() {
  cached = []
  goodUntil = 0
  loading = null
}
