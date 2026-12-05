/*
|--------------------------------------------------------------------------
| Shared HTTP helpers for the website's catalogue pass-throughs
|--------------------------------------------------------------------------
|
| The app calls apibay / IMDb / EgyBest / TopCinema straight from the phone.
| A browser cannot (no CORS, or headers it may not send), so the website asks
| this server instead. These helpers keep every pass-through narrow: fixed
| timeouts, a body size cap, and a short in-memory cache so repeated page
| views do not hammer the upstream sites.
*/

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

/** A failure carrying the translatable key (and HTTP status) the page shows. */
export class CatalogError extends Error {
  constructor(
    message: string,
    public status = 502
  ) {
    super(message)
  }
}

const MAX_BODY = 4 * 1024 * 1024

/** Reads a response body as text, refusing anything larger than [MAX_BODY]. */
export async function readCapped(res: Response, max = MAX_BODY): Promise<string> {
  const len = Number(res.headers.get('content-length') || 0)
  if (len > max) throw new CatalogError('error_request_failed')
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      throw new CatalogError('error_request_failed')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/* ---- Tiny TTL cache ----------------------------------------------------- */

const cache = new Map<string, { at: number; ttl: number; value: unknown }>()
const MAX_ENTRIES = 500

export async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value as T
  const value = await load()
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { at: Date.now(), ttl: ttlMs, value })
  return value
}
