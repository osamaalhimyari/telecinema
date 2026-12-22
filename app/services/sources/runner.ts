import logger from '@adonisjs/core/services/logger'
import { loadScript } from '#services/sources/loader'
import { findSource, recordHealth } from '#services/sources/registry'
import { buildContext } from '#services/sources/context'
import { SourceError, TIMEOUT, UNAVAILABLE } from '#services/sources/errors'

/*
|--------------------------------------------------------------------------
| Running a source script
|--------------------------------------------------------------------------
|
| Loads the script of the row's version, gives it a `ctx`, runs one of its
| functions with a time limit, and turns whatever it returns into one fixed
| shape. At the deadline every request the script makes through `ctx` is
| aborted; a script stuck in pure CPU work cannot be stopped from here
| (scripts run in the server process, by design).
*/

const DEADLINE_MS = 30_000
const MAX_RESULTS = 300
const MAX_CANDIDATES = 30

export type Operation = 'find' | 'episodes' | 'resolve'

export interface SourceQuery {
  name: string
  title: string
  year: string | null
  imdbId: string | null
  type: 'movie' | 'series'
  season: number | null
  episode: number | null
  site: string | null
  link: string | null
  q: string | null
  seasonRef: unknown
  /** The caller can show a list to choose from when the script is not sure which title is meant. */
  choose: boolean
}

export interface SourceResult {
  label: string
  quality: string | null
  size: number | null
  kind: 'mp4' | 'hls' | 'magnet'
  url: string | null
  ref: unknown
  subtitle: string | null
  headers: Record<string, string> | null
  direct: boolean
  extra: Record<string, unknown> | null
}

export interface EpisodeList {
  page: string | null
  /** Suggested room name when the input pointed at one episode (e.g. "x — S01E02"). */
  name: string | null
  season: number | null
  seasons: { number: number; title: string; ref: unknown; episodes?: { number: number; title: string; ref: unknown }[] }[]
  episodes: { number: number; title: string; ref: unknown }[]
  /** Set when the input already pointed at one episode/movie. */
  results?: SourceResult[]
  /** Set when the script is not sure which show is meant: the caller asks again with `seasonRef: ref`. */
  candidates?: { title: string; ref: unknown }[]
}

const str = (v: unknown, max = 2000): string | null => {
  const s = v === null || v === undefined ? '' : String(v).trim()
  return s ? s.slice(0, max) : null
}
const int = (v: unknown): number | null => {
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 && n < 100000 ? n : null
}

/** JSON-safe copy of a ref (≤ 4 KB), or null. */
function cleanRef(v: unknown): unknown {
  if (v === undefined || v === null) return null
  try {
    const s = JSON.stringify(v)
    return s && s.length <= 4096 ? JSON.parse(s) : null
  } catch {
    return null
  }
}

/** Builds a clean query from request input. */
export function queryFrom(input: Record<string, unknown>): SourceQuery {
  const title = str(input.title, 200) ?? str(input.name, 200) ?? ''
  const year = str(input.year, 4)
  const imdb = str(input.imdbId, 20)
  return {
    name: str(input.name, 200) ?? title,
    title,
    year: year && /^\d{4}$/.test(year) ? year : null,
    imdbId: imdb && /^tt\d{5,10}$/.test(imdb) ? imdb : null,
    type: input.type === 'series' ? 'series' : 'movie',
    season: int(input.season),
    episode: int(input.episode),
    site: str(input.site, 300),
    link: str(input.link, 2000),
    q: str(input.q, 200),
    seasonRef: cleanRef(input.seasonRef),
    choose: input.choose === true || input.choose === 'true' || input.choose === 1 || input.choose === '1',
  }
}

function headersOf(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== 'object') return null
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (/^[\w-]{1,60}$/.test(k) && val !== null && val !== undefined) out[k] = String(val).slice(0, 1000)
  }
  return Object.keys(out).length ? out : null
}

function result(v: any): SourceResult | null {
  if (!v || typeof v !== 'object') return null
  const url = str(v.url, 8192)
  const ref = cleanRef(v.ref)
  if (!url && ref === null) return null
  if (url && !/^(https?:|magnet:)/i.test(url)) return null
  const kind = v.kind === 'hls' || v.kind === 'magnet' ? v.kind : url?.startsWith('magnet:') ? 'magnet' : /\.m3u8/i.test(url ?? '') ? 'hls' : 'mp4'
  let extra: Record<string, unknown> | null = null
  if (v.extra && typeof v.extra === 'object') extra = cleanRef(v.extra) as Record<string, unknown> | null
  const size = Number(v.size)
  return {
    label: str(v.label, 300) ?? str(v.quality, 40) ?? 'Video',
    quality: str(v.quality, 40),
    size: Number.isFinite(size) && size > 0 ? Math.round(size) : null,
    kind,
    url,
    ref,
    subtitle: str(v.subtitle, 2000),
    headers: headersOf(v.headers),
    direct: v.direct !== false,
    extra,
  }
}

function results(v: unknown): SourceResult[] {
  const list = Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []
  return list.map(result).filter((r): r is SourceResult => r !== null).slice(0, MAX_RESULTS)
}

function episodeRows(v: unknown) {
  if (!Array.isArray(v)) return []
  return v
    .filter((e) => e && typeof e === 'object')
    .map((e: any) => ({ number: int(e.number ?? e.episode) ?? 0, title: str(e.title, 200) ?? '', ref: cleanRef(e.ref) }))
    .slice(0, 2000)
}

function episodeList(v: any): EpisodeList {
  const out: EpisodeList = {
    page: str(v?.page, 2000),
    name: str(v?.name, 200),
    season: int(v?.season),
    seasons: [],
    episodes: episodeRows(v?.episodes),
  }
  if (Array.isArray(v?.seasons)) {
    out.seasons = v.seasons
      .filter((s: unknown) => s && typeof s === 'object')
      .map((s: any) => {
        const row: EpisodeList['seasons'][number] = {
          number: int(s.number ?? s.season) ?? 0,
          title: str(s.title, 200) ?? '',
          ref: cleanRef(s.ref),
        }
        if (Array.isArray(s.episodes)) row.episodes = episodeRows(s.episodes)
        return row
      })
      .slice(0, 200)
  }
  if (v?.results !== undefined) out.results = results(v.results)
  if (Array.isArray(v?.candidates)) {
    out.candidates = v.candidates
      .filter((c: unknown) => c && typeof c === 'object')
      .map((c: any) => ({ title: str(c.title, 200) ?? '', ref: cleanRef(c.ref) }))
      .filter((c: { title: string; ref: unknown }) => c.title && c.ref !== null)
      .slice(0, MAX_CANDIDATES)
  }
  return out
}

export interface RunOptions {
  lang?: string
  /** Admin "Test": run even when the source is turned off. */
  allowInactive?: boolean
}

export async function runSource(key: string, op: 'find', input: SourceQuery, o?: RunOptions): Promise<SourceResult[]>
export async function runSource(key: string, op: 'episodes', input: SourceQuery, o?: RunOptions): Promise<EpisodeList>
export async function runSource(key: string, op: 'resolve', input: unknown, o?: RunOptions): Promise<SourceResult[]>
export async function runSource(key: string, op: Operation, input: unknown, o: RunOptions = {}): Promise<unknown> {
  const row = await findSource(key)
  if (!row || (!row.isActive && !o.allowInactive)) throw new SourceError('source_not_available', 404)

  const mod = await loadScript(row.key, row.version)
  const fn = mod[op]
  if (typeof fn !== 'function') throw new SourceError('source_op_unsupported', 400)

  const deadline = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      deadline.abort()
      reject(new SourceError(TIMEOUT, 504))
    }, DEADLINE_MS)
  })

  const site = op === 'resolve' ? null : (input as SourceQuery).site
  try {
    const ctx = await buildContext({ row, meta: mod.meta, lang: o.lang ?? 'en', signal: deadline.signal, site })
    const raw = await Promise.race([fn(ctx, input), timeout])
    const out = op === 'episodes' ? episodeList(raw) : results(raw)
    void recordHealth(key, null)
    return out
  } catch (e) {
    if (e instanceof SourceError) {
      if (e.status >= 500) void recordHealth(key, `${op}: ${e.key}`)
      throw e
    }
    const msg = (e as Error)?.stack ?? String(e)
    logger.warn(`[source:${key}] ${op} failed: ${msg.slice(0, 800)}`)
    void recordHealth(key, `${op}: ${(e as Error)?.message ?? e}`)
    throw new SourceError(UNAVAILABLE, 502)
  } finally {
    clearTimeout(timer)
  }
}
