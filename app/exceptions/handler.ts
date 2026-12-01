import app from '@adonisjs/core/services/app'
import { type HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import type { StatusPageRange, StatusPageRenderer } from '@adonisjs/core/types/http'
import { KEY_COOKIE, PROXY_PREFIX, fromProxyPath, toProxy } from '#services/browse_proxy'

/** Proxied url for a stray root-path request from a proxied page, or null. */
function browseFallback(ctx: HttpContext): string | null {
  const referer = ctx.request.header('referer')
  if (!referer || !ctx.request.plainCookie(KEY_COOKIE, { encoded: false })) return null
  try {
    const ref = new URL(referer)
    if (!ref.pathname.startsWith(PROXY_PREFIX)) return null
    const site = fromProxyPath(ref.pathname.slice(PROXY_PREFIX.length))
    if (!site) return null
    return toProxy(new URL(ctx.request.request.url ?? '/', site.origin).href)
  } catch {
    return null
  }
}

export default class HttpExceptionHandler extends ExceptionHandler {
  /**
   * In debug mode, the exception handler will display verbose errors
   * with pretty printed stack traces.
   */
  protected debug = !app.inProduction

  /**
   * Status pages are used to display a custom HTML pages for certain error
   * codes. You might want to enable them in production only, but feel
   * free to enable them in development as well.
   */
  protected renderStatusPages = app.inProduction

  /**
   * Status pages is a collection of error code range and a callback
   * to return the HTML contents to send as a response.
   */
  protected statusPages: Record<StatusPageRange, StatusPageRenderer> = {
    '404': (error, { view }) => {
      return view.render('pages/errors/not_found', { error })
    },
    '500..599': (error, { view }) => {
      return view.render('pages/errors/server_error', { error })
    },
  }

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext) {
    // In-app browser: a proxied page asked for a root path ("/api/x") that its
    // scripts built at runtime, so it landed on our origin. Send it on to the
    // same path on the site the page came from.
    if ((error as { code?: string })?.code === 'E_ROUTE_NOT_FOUND') {
      const target = browseFallback(ctx)
      if (target) return ctx.response.status(307).header('location', target).send('')
    }
    return super.handle(error, ctx)
  }

  /**
   * The method is used to report error to the logging service or
   * the a third party error monitoring service.
   *
   * @note You should not attempt to send a response from this method.
   */
  async report(error: unknown, ctx: HttpContext) {
    return super.report(error, ctx)
  }
}
