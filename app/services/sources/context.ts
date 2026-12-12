import logger from '@adonisjs/core/services/logger'
import type Source from '#models/source'
import type { SourceMeta } from '#services/sources/loader'
import { activeSites } from '#services/sources/registry'
import { SourceError, NOT_FOUND, UNAVAILABLE } from '#services/sources/errors'
import { hostMatcher, sourceRequest, type RequestOptions } from '#services/sources/net'

/*
|--------------------------------------------------------------------------
| `ctx` — everything a source script is given
|--------------------------------------------------------------------------
|
| Scripts import nothing from the app; this object is their whole toolbox.
| See instructions/04-writing-a-source-script.md for the contract.
*/

const cache = new Map<string, { until: number; value: unknown }>()
const MAX_CACHE = 1000

function slug(text: string): string {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export interface BuildOptions {
  row: Source
  meta: SourceMeta
  lang: string
  signal: AbortSignal
  /** The mirror the user picked, if any. */
  site?: string | null
}

export async function buildContext(o: BuildOptions) {
  const key = o.row.key
  const rows = await activeSites(key)
  const siteUrls = rows.length ? rows.map((r) => r.url) : (o.meta.sites ?? [])
  const siteHosts: string[] = []
  for (const u of siteUrls) {
    try {
      siteHosts.push(new URL(u).hostname)
    } catch {}
  }
  const allowed = hostMatcher([...(o.row.hostList ?? o.meta.hosts ?? []), ...siteHosts])
  const picked = o.site ? siteUrls.find((u) => u.replace(/\/+$/, '') === String(o.site).replace(/\/+$/, '')) : null

  const request = (url: string, opts: RequestOptions = {}) => sourceRequest(url, opts, allowed, o.signal)

  return {
    key,
    lang: o.lang === 'ar' ? 'ar' : 'en',
    signal: o.signal,
    /** Full response: { status, url (final), headers, body }. */
    request,
    /** Body text when the status is 200, else null. */
    async text(url: string, opts: RequestOptions = {}) {
      const r = await request(url, opts)
      return r.status === 200 ? r.body : null
    },
    /** Parsed JSON when the status is 200 and the body parses, else null. */
    async json(url: string, opts: RequestOptions = {}) {
      const r = await request(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers ?? {}) } })
      if (r.status !== 200) return null
      try {
        return JSON.parse(r.body)
      } catch {
        return null
      }
    },
    /** Status, final url and headers only. */
    head(url: string, opts: RequestOptions = {}) {
      return request(url, { ...opts, readBody: false })
    },
    /** The mirror the user picked, else the first active one ('' when none). */
    site(): string {
      return (picked ?? siteUrls[0] ?? '').replace(/\/+$/, '')
    },
    sites(): string[] {
      return siteUrls.map((u) => u.replace(/\/+$/, ''))
    },
    async cache<T>(name: string, seconds: number, load: () => Promise<T>): Promise<T> {
      const k = `${key}:${name}`
      const hit = cache.get(k)
      if (hit && hit.until > Date.now()) return hit.value as T
      const value = await load()
      if (cache.size >= MAX_CACHE) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(k, { until: Date.now() + seconds * 1000, value })
      return value
    },
    slug,
    decode: safeDecode,
    log(message: string) {
      logger.info(`[source:${key}] ${String(message).slice(0, 500)}`)
    },
    /** Stop with a translatable key, e.g. ctx.fail('mysite_not_found', 404). */
    fail(messageKey: string, status = 404): never {
      throw new SourceError(String(messageKey || NOT_FOUND), status)
    },
    notFound(messageKey = NOT_FOUND): never {
      throw new SourceError(messageKey, 404)
    },
    unavailable(messageKey = UNAVAILABLE): never {
      throw new SourceError(messageKey, 502)
    },
    /** True when an error came from ctx (a refused host, a timeout, an unreachable site). */
    isSourceError(e: unknown): boolean {
      return e instanceof SourceError
    },
  }
}

export type SourceContext = Awaited<ReturnType<typeof buildContext>>
