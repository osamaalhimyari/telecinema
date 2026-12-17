import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { SourceError, UNAVAILABLE } from '#services/sources/errors'

/*
|--------------------------------------------------------------------------
| The only network access a source script gets
|--------------------------------------------------------------------------
|
| A script runs inside the server, so every url it asks for is a request made
| from inside our network. This file — not the script — decides what may be
| fetched: the host must match the source's allow-list (its hosts + its
| mirror urls, or `*` for "any public host"), private / local addresses are
| always refused, and every redirect hop is checked the same way.
*/

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const DEFAULT_TIMEOUT = 25_000
const DEFAULT_MAX_BYTES = 3 * 1024 * 1024
/** As many as a browser follows: an old TopCinema address takes 13 hops to the live one. */
const MAX_REDIRECTS = 20

export interface RequestOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  /** `follow` (default) follows redirects inside the allow-list; `manual` returns the 3xx. */
  redirect?: 'follow' | 'manual'
  timeout?: number
  maxBytes?: number
  /** false = don't read the body (status, final url and headers only). */
  readBody?: boolean
}

export interface SourceResponse {
  status: number
  /** The final url after redirects. */
  url: string
  headers: Record<string, string>
  body: string
}

/** True for loopback, private, link-local, CGNAT and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  const addr = ip.replace(/^\[|\]$/g, '').split('%')[0]
  if (isIP(addr) === 4) return isPrivateV4(addr)
  if (isIP(addr) !== 6) return true // not an address: never treat as public
  const h = expandV6(addr)
  if (!h) return true
  const embedded = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  // ::/96 (unspecified, loopback, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped).
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0 || h[5] === 0xffff)) {
    return h[5] === 0 && h[6] === 0 ? true : isPrivateV4(embedded(h[6], h[7]))
  }
  // 64:ff9b::/96 NAT64 carries an IPv4 address; 64:ff9b:1::/48 is local NAT64.
  if (h[0] === 0x64 && h[1] === 0xff9b) return h[2] === 1 || isPrivateV4(embedded(h[6], h[7]))
  // 2002::/16 6to4 carries an IPv4 address in the next 32 bits.
  if (h[0] === 0x2002) return isPrivateV4(embedded(h[1], h[2]))
  return (
    (h[0] & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (h[0] & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (h[0] & 0xffc0) === 0xfec0 || // fec0::/10 site-local
    (h[0] & 0xff00) === 0xff00 || // ff00::/8 multicast
    (h[0] === 0x2001 && h[1] === 0) || // 2001::/32 Teredo
    (h[0] === 0x2001 && h[1] === 0x0db8) || // documentation
    (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) // 100::/64 discard
  )
}

function isPrivateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number)
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  )
}

/** An IPv6 address as its 8 16-bit groups (handles `::` and a dotted IPv4 tail), or null. */
function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase()
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (v4) {
    const p = v4[1].split('.').map(Number)
    s = s.slice(0, -v4[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0
  const groups = [...left, ...Array(Math.max(fill, 0)).fill('0'), ...right]
  if (groups.length !== 8) return null
  const out = groups.map((g) => Number.parseInt(g, 16))
  return out.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? out : null
}

/** Refuses a hostname that is, or resolves to, a non-public address. */
export async function assertPublicHost(hostname: string): Promise<void> {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    throw new SourceError('source_blocked_host', 403)
  }
  if (isIP(h)) {
    if (isPrivateAddress(h)) throw new SourceError('source_blocked_host', 403)
    return
  }
  let addrs: { address: string }[]
  try {
    addrs = await lookup(h, { all: true })
  } catch {
    throw new SourceError(UNAVAILABLE, 502)
  }
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new SourceError('source_blocked_host', 403)
  }
}

/**
 * Builds the "may this host be fetched" test from a list of patterns:
 * `example.com` (that host and its subdomains), `*.example.com` (subdomains
 * only), `*` (any public host).
 */
export function hostMatcher(patterns: string[]): (hostname: string) => boolean {
  const list = patterns.map((p) => p.trim().toLowerCase()).filter(Boolean)
  const any = list.includes('*')
  return (hostname: string) => {
    if (any) return true
    const h = hostname.toLowerCase()
    return list.some((p) => {
      if (p.startsWith('*.')) return h.endsWith(p.slice(1))
      return h === p || h.endsWith(`.${p}`)
    })
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  const len = Number(res.headers.get('content-length') || 0)
  if (len > max) throw new SourceError('source_response_too_large', 502)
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
      throw new SourceError('source_response_too_large', 502)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * A checked fetch that hands back the raw response (body not read): every hop
 * must be http(s), inside `allowed`, and a public address. Used by the stream
 * relay (/ext/:slug), which pipes the body to the viewer.
 */
export async function safeFetch(
  rawUrl: string,
  headers: Record<string, string>,
  allowed: (hostname: string) => boolean,
  signal: AbortSignal
): Promise<{ res: Response; url: string }> {
  let current: URL
  try {
    current = new URL(rawUrl)
  } catch {
    throw new SourceError('source_bad_url', 400)
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== 'https:' && current.protocol !== 'http:') throw new SourceError('source_bad_url', 400)
    if (!allowed(current.hostname)) throw new SourceError('source_blocked_host', 403)
    await assertPublicHost(current.hostname)
    let res: Response
    try {
      res = await fetch(current, { headers: { 'User-Agent': BROWSER_UA, ...headers }, redirect: 'manual', signal })
    } catch {
      throw new SourceError(UNAVAILABLE, 502)
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel().catch(() => {})
      current = new URL(res.headers.get('location')!, current)
      continue
    }
    return { res, url: current.toString() }
  }
  throw new SourceError(UNAVAILABLE, 502)
}

/**
 * One request on behalf of a script. Throws `SourceError('source_blocked_host')`
 * for a host outside the allow-list, `SourceError('source_unavailable')` when
 * the site can't be reached; any HTTP status (404, 500…) is returned, not thrown.
 */
export async function sourceRequest(
  rawUrl: string,
  opts: RequestOptions,
  allowed: (hostname: string) => boolean,
  signal: AbortSignal
): Promise<SourceResponse> {
  let current: URL
  try {
    current = new URL(rawUrl)
  } catch {
    throw new SourceError('source_bad_url', 400)
  }
  const method = (opts.method ?? 'GET').toUpperCase()
  const headers: Record<string, string> = { 'User-Agent': BROWSER_UA, ...(opts.headers ?? {}) }
  const timeout = AbortSignal.timeout(Math.min(opts.timeout ?? DEFAULT_TIMEOUT, 60_000))
  const both = AbortSignal.any([signal, timeout])

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== 'https:' && current.protocol !== 'http:') {
      throw new SourceError('source_bad_url', 400)
    }
    if (!allowed(current.hostname)) throw new SourceError('source_blocked_host', 403)
    await assertPublicHost(current.hostname)

    let res: Response
    try {
      res = await fetch(current, {
        method: hop === 0 ? method : 'GET',
        headers,
        body: hop === 0 && method !== 'GET' && method !== 'HEAD' ? opts.body : undefined,
        redirect: 'manual',
        signal: both,
      })
    } catch (e) {
      if (signal.aborted) throw new SourceError('source_timeout', 504)
      throw new SourceError(UNAVAILABLE, 502)
    }

    if (res.status >= 300 && res.status < 400 && res.headers.get('location') && opts.redirect !== 'manual') {
      await res.body?.cancel().catch(() => {})
      current = new URL(res.headers.get('location')!, current)
      continue
    }

    const out: SourceResponse = {
      status: res.status,
      url: current.toString(),
      headers: Object.fromEntries(res.headers.entries()),
      body: '',
    }
    if (opts.readBody === false || method === 'HEAD') {
      await res.body?.cancel().catch(() => {})
    } else {
      out.body = await readCapped(res, opts.maxBytes ?? DEFAULT_MAX_BYTES)
    }
    return out
  }
  throw new SourceError(UNAVAILABLE, 502)
}
