import { existsSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { dictionary, normalizeLang, translator } from '#services/i18n'

/**
 * Website look and language for every page: reads the `wp_lang` (en | ar) and
 * `wp_theme` (dark | light) cookies and shares `lang`, `dir`, `theme`, `t()`
 * and the client dictionary with the views.
 */
export default class UiMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const lang = normalizeLang(ctx.request.plainCookie('wp_lang', { encoded: false }))
    const theme = ctx.request.plainCookie('wp_theme', { encoded: false }) === 'light' ? 'light' : 'dark'
    if ('view' in ctx && ctx.view) {
      ctx.view.share({
        lang,
        dir: lang === 'ar' ? 'rtl' : 'ltr',
        theme,
        t: translator(lang),
        // Navigation shows a page only once its view exists.
        pageReady: (name: string) => existsSync(app.makePath('resources/views/pages', `${name}.edge`)),
        i18nJson: () => JSON.stringify(dictionary(lang)).replace(/</g, '\u003c'),
      })
    }
    return next()
  }
}
