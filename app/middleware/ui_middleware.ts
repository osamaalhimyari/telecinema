import { getSettingSync } from '#services/app_settings'
import { existsSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { dictionary, normalizeLang, translator } from '#services/i18n'
import type User from '#models/user'

/**
 * Website look and language for every page: reads the `wp_lang` (en | ar) and
 * `wp_theme` (dark | light) cookies and shares `lang`, `dir`, `theme`, `t()`
 * and the client dictionary with the views.
 */
export default class UiMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const cookieLang = ctx.request.plainCookie('wp_lang', { encoded: false })
    const cookieTheme = ctx.request.plainCookie('wp_theme', { encoded: false })
    // Signed in: the account's saved choice wins (it follows the user to every
    // device). The first time, the browser's current choice is saved for them.
    const user = ctx.auth?.use('web')?.user as User | undefined
    if (user && (!user.lang || !user.theme) && (cookieLang || cookieTheme)) {
      if (!user.lang && (cookieLang === 'en' || cookieLang === 'ar')) user.lang = cookieLang
      if (!user.theme && (cookieTheme === 'dark' || cookieTheme === 'light')) user.theme = cookieTheme
      if (user.$isDirty) await user.save().catch(() => {})
    }
    const lang = normalizeLang(user?.lang || cookieLang)
    const theme = (user?.theme || cookieTheme) === 'light' ? 'light' : 'dark'
    if (user?.lang && cookieLang !== user.lang) ctx.response.plainCookie('wp_lang', user.lang, { encode: false, maxAge: '1y', httpOnly: false })
    if (user?.theme && cookieTheme !== user.theme) ctx.response.plainCookie('wp_theme', user.theme, { encode: false, maxAge: '1y', httpOnly: false })
    if ('view' in ctx && ctx.view) {
      ctx.view.share({
        lang,
        dir: lang === 'ar' ? 'rtl' : 'ltr',
        theme,
        t: translator(lang),
        // Navigation shows a page only once its view exists.
        pageReady: (name: string) => existsSync(app.makePath('resources/views/pages', `${name}.edge`)),
        i18nJson: () => JSON.stringify(dictionary(lang)).replace(/</g, '\u003c'),
        // Admin → Settings → Stream rooms (pickers offer "Stream" only when on).
        streamEnabled: () => getSettingSync<boolean>('stream', 'enabled') !== false,
      })
    }
    return next()
  }
}
