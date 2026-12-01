import { Readable } from 'node:stream'
import type { HttpContext } from '@adonisjs/core/http'
import env from '#start/env'
import {
  KEY_COOKIE,
  PROXY_PREFIX,
  fromProxyPath,
  isPublicHost,
  rewriteCss,
  rewriteHtml,
  rewriteSetCookie,
  siteCookies,
  toProxy,
} from '#services/browse_proxy'

/** Search engine used when the address bar holds words instead of a url. */
const SEARCH_URL = 'https://html.duckduckgo.com/html/?q='
const HOME_URL = 'https://html.duckduckgo.com/html/'

/** Request headers passed through to the site. */
const FORWARD_REQ = ['user-agent', 'accept', 'accept-language', 'range', 'content-type', 'if-none-match', 'if-modified-since', 'cache-control']

/** Response headers passed back to the app. */
const FORWARD_RES = ['content-type', 'content-range', 'accept-ranges', 'cache-control', 'expires', 'last-modified', 'etag', 'content-disposition', 'content-language']

/**
 * In-app browser proxy. The app's Browser screen opens `/browse/start` with
 * the access key once (it becomes an http-only cookie), then every page and
 * asset is fetched by this server, so sites see the server's IP.
 *
 * Disabled (404) unless BROWSE_PROXY_KEY is set; refused without the key.
 */
export default class BrowseController {
  private key(): string {
    return (env.get('BROWSE_PROXY_KEY') ?? '').trim()
  }

  private authorized(request: HttpContext['request']): boolean {
    const key = this.key()
    return key.length > 0 && request.plainCookie(KEY_COOKIE, { encoded: false }) === key
  }

  /** Text typed in the address bar → a url to open. */
  static target(input: string): string {
    const text = input.trim()
    if (!text) return HOME_URL
    if (/^https?:\/\//i.test(text)) return text
    if (!/\s/.test(text) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(text)) return `https://${text}`
    return SEARCH_URL + encodeURIComponent(text)
  }

  /** GET /browse/start?key=…&url=… — stores the key cookie, opens the url. */
  async start({ request, response }: HttpContext) {
    const key = this.key()
    if (!key) return response.notFound('Not found')
    const given = String(request.input('key') ?? '')
    if (given !== key && !this.authorized(request)) return response.forbidden('Browser access denied.')
    response.plainCookie(KEY_COOKIE, key, {
      encode: false,
      httpOnly: true,
      sameSite: 'lax',
      // Root path so a proxied page's stray root requests ("/api/x") still
      // carry it to the fallback in the exception handler.
      path: '/',
      maxAge: '30d',
      secure: request.secure(),
    })
    const target = BrowseController.target(String(request.input('url') ?? ''))
    try {
      // Set by hand: redirect() would carry ?key=… along into the address.
      return response.status(302).header('location', toProxy(target)).send('')
    } catch {
      return response.badRequest('That address is not valid.')
    }
  }

  /** ANY /browse/p/* — fetch the real url and relay it. */
  async proxy({ request, response }: HttpContext) {
    if (!this.key()) return response.notFound('Not found')
    if (!this.authorized(request)) return response.forbidden('Browser access denied — open it from the app.')

    const rawUrl = request.request.url ?? ''
    const target = fromProxyPath(rawUrl.slice(PROXY_PREFIX.length))
    if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:')) {
      return response.badRequest('That address is not valid.')
    }
    if (!(await isPublicHost(target.hostname))) {
      return response.forbidden('That address is not allowed.')
    }

    const method = request.method()
    const headers: Record<string, string> = {}
    for (const name of FORWARD_REQ) {
      const v = request.header(name)
      if (v) headers[name] = v
    }
    if (!headers['user-agent']) {
      headers['user-agent'] =
        'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'
    }
    const cookies = siteCookies(request.header('cookie'))
    if (cookies) headers['cookie'] = cookies
    // Referer / Origin: report the real site, not our proxy path.
    const referer = request.header('referer')
    if (referer) {
      try {
        const refPath = new URL(referer).pathname + new URL(referer).search
        if (refPath.startsWith(PROXY_PREFIX)) {
          const real = fromProxyPath(refPath.slice(PROXY_PREFIX.length))
          if (real) {
            headers['referer'] = real.href
            if (method !== 'GET' && method !== 'HEAD') headers['origin'] = real.origin
          }
        }
      } catch {}
    }

    let body: string | undefined
    if (method !== 'GET' && method !== 'HEAD') {
      body = request.raw() ?? undefined
    }

    // Timeout only until the headers arrive — a long video keeps streaming.
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 30_000)
    let upstream: Response
    try {
      upstream = await fetch(target, { method, headers, body, redirect: 'manual', signal: abort.signal })
    } catch {
      clearTimeout(timer)
      return response.status(502).send('The site could not be reached from the server.')
    } finally {
      clearTimeout(timer)
    }

    response.status(upstream.status)

    // Redirects stay on the proxy.
    const location = upstream.headers.get('location')
    if (location) {
      try {
        response.header('location', toProxy(new URL(location, target).href))
      } catch {}
    }

    // Cookies are scoped to the site's proxied path.
    for (const raw of upstream.headers.getSetCookie()) {
      const cookie = rewriteSetCookie(raw, target, request.secure())
      if (cookie) response.append('set-cookie', cookie)
    }

    for (const name of FORWARD_RES) {
      const v = upstream.headers.get(name)
      if (v) response.header(name, v)
    }

    const type = (upstream.headers.get('content-type') ?? '').toLowerCase()
    const noBody = method === 'HEAD' || [204, 304].includes(upstream.status) || !upstream.body

    if (noBody) {
      return response.send('')
    }
    if (type.includes('text/html') || type.includes('application/xhtml')) {
      const html = await upstream.text()
      return response.send(rewriteHtml(html, target))
    }
    if (type.includes('text/css')) {
      const css = await upstream.text()
      return response.send(rewriteCss(css, target))
    }

    // Everything else streams through untouched. fetch() already decoded any
    // gzip/br, so only pass the length on when the body was not encoded.
    const encoded = !!upstream.headers.get('content-encoding')
    const length = upstream.headers.get('content-length')
    if (length && !encoded) response.header('content-length', length)
    return response.stream(Readable.fromWeb(upstream.body as any))
  }
}
