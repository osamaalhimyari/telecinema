/*
| Edge globals shared by the admin views.
*/
import edge from 'edge.js'
import { formatDate } from '#services/format_date'
import { getSettingSync } from '#services/app_settings'
import { eventThemeHead } from '#services/event_themes'

edge.global('formatDate', formatDate)

/**
 * `{{ icon('name') }}` — an icon from the website's set (public/icons.svg).
 * Page scripts use the twin helper in public/js/ui.js. Bump ICONS_VERSION in
 * both when the set changes.
 */
const ICONS_VERSION = 8
/**
 * Android package of the app, for the website's "Open in the app?" question
 * on shared links (admin Settings → Android app; the shipped id otherwise).
 */
edge.global('appPackage', () => getSettingSync<string>('app', 'android_package') || 'net.runasp.telecinema')

/**
 * `{{{ eventThemeHead() }}}` in a page's <head>: the active event theme's
 * colours and effects (Admin → Themes). Empty when no theme is active.
 */
edge.global('eventThemeHead', () => eventThemeHead())

edge.global('icon', (name: string, cls: string = '') => {
  const safe = String(name).replace(/[^a-z0-9-]/g, '')
  const extra = String(cls).replace(/[^A-Za-z0-9 _-]/g, '')
  return edge.globals.html.safe(
    `<svg class="icon${extra ? ' ' + extra : ''}" aria-hidden="true" focusable="false"><use href="/icons.svg?v=${ICONS_VERSION}#i-${safe}"></use></svg>`
  )
})
