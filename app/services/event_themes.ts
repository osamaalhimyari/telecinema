import EventTheme from '#models/event_theme'

/*
|--------------------------------------------------------------------------
| Event themes
|--------------------------------------------------------------------------
|
| A theme is one JSON file the admin uploads (Admin → Themes). It only
| describes things: colours, particles and one character. It carries no code,
| no CSS and no links, so the website and the app can both draw it with their
| own small engine (public/js/event_theme.js, and the app's event_theme
| feature). Both engines know the same fixed words:
|
|   particles: fall | rise | twinkle
|   character: cross | float | swing | peek
|
| A file that only uses these words works without a new build of the site or
| the app. A new word needs both engines changed.
|
| Format 1:
|
| {
|   "format": 1,
|   "key": "christmas",
|   "name": { "en": "Christmas", "ar": "..." },
|   "colors": { "dark": { "accent": "#e23b3b", ... }, "light": { ... } },
|   "particles": [ { "kind": "fall", "glyphs": ["❄"], "colors": ["#ffffff"],
|                    "count": 24, "size": [10, 22], "speed": [5, 12],
|                    "sway": 3, "spin": 0, "opacity": [0.4, 0.9] } ],
|   "character": { "svg": "<svg ...>", "width": 30, "motion": "cross",
|                  "lane": "top", "every": 30, "duration": 12 }
| }
|
| Units: size in px; speed in % of the screen height per second; sway in % of
| the screen width; spin in degrees per second; width in % of the screen's
| shorter side; every and duration in seconds.
*/

export const THEME_FORMAT = 1
export const MAX_THEME_BYTES = 200 * 1024
export const MAX_SVG_CHARS = 80_000

export const COLOR_KEYS = [
  'accent',
  'accentAlt',
  'onAccent',
  'background',
  'surface',
  'surface2',
  'border',
  'text',
  'textDim',
] as const
export type ColorKey = (typeof COLOR_KEYS)[number]
export type Palette = Partial<Record<ColorKey, string>>

export const PARTICLE_KINDS = ['fall', 'rise', 'twinkle'] as const
export const CHARACTER_MOTIONS = ['cross', 'float', 'swing', 'peek'] as const
export const CHARACTER_LANES = ['top', 'bottom'] as const

export interface ThemeParticles {
  kind: (typeof PARTICLE_KINDS)[number]
  glyphs: string[]
  colors: string[]
  count: number
  size: [number, number]
  speed: [number, number]
  sway: number
  spin: number
  opacity: [number, number]
}

export interface ThemeCharacter {
  svg: string
  width: number
  motion: (typeof CHARACTER_MOTIONS)[number]
  lane: (typeof CHARACTER_LANES)[number]
  every: number
  duration: number
}

export interface ThemeConfig {
  format: number
  key: string
  name: { en: string; ar: string }
  colors: { dark?: Palette; light?: Palette }
  particles: ThemeParticles[]
  character: ThemeCharacter | null
}

/** A theme file the admin must fix; the message names the field. */
export class ThemeError extends Error {}

const HEX = /^#[0-9a-fA-F]{6}$/
const KEY = /^[a-z0-9][a-z0-9-]{1,30}$/

/** Things an SVG picture never needs, and that must never reach a page. */
const SVG_FORBIDDEN: [RegExp, string][] = [
  [/<\s*script/i, 'a <script>'],
  [/<\s*foreignObject/i, 'a <foreignObject>'],
  [/<\s*(iframe|object|embed|image|style|link|meta|a)\b/i, 'an <image>, <style>, <a> or embedded page'],
  [/<\s*(animate|set|animateTransform|animateMotion)\b/i, 'an SVG animation tag (the theme moves the picture itself)'],
  [/\son[a-z]+\s*=/i, 'an event handler (on...=)'],
  [/(javascript|data|https?|ftp)\s*:/i, 'a link (http:, data:, javascript:)'],
  [/<!\s*(ENTITY|DOCTYPE)/i, 'a DOCTYPE or ENTITY'],
  [/<\?/i, 'an <?xml ...?> line'],
  [/href\s*=\s*["']\s*[^#"'\s]/i, 'a link to another file (href)'],
  [/url\(\s*["']?\s*[^#"'\s)]/i, 'a url(...) to another file'],
]

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function num(v: unknown, field: string, min: number, max: number, fallback?: number): number {
  if (v === undefined || v === null) {
    if (fallback !== undefined) return fallback
    throw new ThemeError(`${field} is missing.`)
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ThemeError(`${field} must be a number.`)
  if (v < min || v > max) throw new ThemeError(`${field} must be between ${min} and ${max}.`)
  return v
}

function range(v: unknown, field: string, min: number, max: number, fallback: [number, number]): [number, number] {
  if (v === undefined || v === null) return fallback
  if (typeof v === 'number') return [num(v, field, min, max), num(v, field, min, max)]
  if (!Array.isArray(v) || v.length !== 2) throw new ThemeError(`${field} must be two numbers, like [${fallback}].`)
  const a = num(v[0], `${field}[0]`, min, max)
  const b = num(v[1], `${field}[1]`, min, max)
  return a <= b ? [a, b] : [b, a]
}

function hexList(v: unknown, field: string, max: number): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > max) throw new ThemeError(`${field} must be a list of at most ${max} colours.`)
  return v.map((c, i) => {
    if (typeof c !== 'string' || !HEX.test(c)) throw new ThemeError(`${field}[${i}] must be a colour like #ff8800.`)
    return c.toLowerCase()
  })
}

function palette(v: unknown, field: string): Palette | undefined {
  if (v === undefined || v === null) return undefined
  if (!isObject(v)) throw new ThemeError(`${field} must be an object of colours.`)
  const out: Palette = {}
  for (const key of COLOR_KEYS) {
    const c = v[key]
    if (c === undefined || c === null) continue
    if (typeof c !== 'string' || !HEX.test(c)) throw new ThemeError(`${field}.${key} must be a colour like #ff8800.`)
    out[key] = c.toLowerCase()
  }
  return Object.keys(out).length ? out : undefined
}

function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[], fallback?: T): T {
  if ((v === undefined || v === null) && fallback !== undefined) return fallback
  if (typeof v !== 'string' || !allowed.includes(v as T)) {
    throw new ThemeError(`${field} must be one of: ${allowed.join(', ')}.`)
  }
  return v as T
}

function particles(v: unknown): ThemeParticles[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > 4) throw new ThemeError('particles must be a list of at most 4 groups.')
  const out = v.map((p, i) => {
    const f = `particles[${i}]`
    if (!isObject(p)) throw new ThemeError(`${f} must be an object.`)
    const glyphs = p.glyphs
    if (!Array.isArray(glyphs) || glyphs.length < 1 || glyphs.length > 8) {
      throw new ThemeError(`${f}.glyphs must list 1 to 8 characters, like ["❄"].`)
    }
    for (const [j, g] of glyphs.entries()) {
      if (typeof g !== 'string' || !g.trim() || g.length > 8 || /[<>&\s]/.test(g)) {
        throw new ThemeError(`${f}.glyphs[${j}] must be one character or emoji.`)
      }
    }
    return {
      kind: oneOf(p.kind, `${f}.kind`, PARTICLE_KINDS),
      glyphs: glyphs as string[],
      colors: hexList(p.colors, `${f}.colors`, 6),
      count: Math.round(num(p.count, `${f}.count`, 1, 60)),
      size: range(p.size, `${f}.size`, 6, 64, [10, 22]),
      speed: range(p.speed, `${f}.speed`, 0.5, 60, [5, 12]),
      sway: num(p.sway, `${f}.sway`, 0, 20, 2),
      spin: num(p.spin, `${f}.spin`, 0, 360, 0),
      opacity: range(p.opacity, `${f}.opacity`, 0.05, 1, [0.4, 0.9]),
    }
  })
  const total = out.reduce((sum, p) => sum + p.count, 0)
  if (total > 80) throw new ThemeError(`particles: ${total} in all is too many (80 at most), to keep phones cool.`)
  return out
}

function character(v: unknown): ThemeCharacter | null {
  if (v === undefined || v === null) return null
  if (!isObject(v)) throw new ThemeError('character must be an object.')
  const svg = typeof v.svg === 'string' ? v.svg.trim() : ''
  if (!svg) throw new ThemeError('character.svg is missing (the picture, as SVG text).')
  if (svg.length > MAX_SVG_CHARS) throw new ThemeError(`character.svg is too large (${MAX_SVG_CHARS} characters at most).`)
  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>\s*$/i.test(svg)) {
    throw new ThemeError('character.svg must start with <svg and end with </svg>.')
  }
  if (!/viewBox\s*=\s*["'][-\d.\s,]+["']/i.test(svg)) throw new ThemeError('character.svg needs a viewBox.')
  // The SVG namespace is the one address a picture may name.
  const body = svg.replace(/\sxmlns(:[a-z]+)?\s*=\s*(["'])http:\/\/www\.w3\.org\/[a-z0-9/]+\2/gi, '')
  for (const [pattern, what] of SVG_FORBIDDEN) {
    if (pattern.test(body)) throw new ThemeError(`character.svg must be a plain picture: it has ${what}.`)
  }
  return {
    svg,
    width: num(v.width, 'character.width', 8, 60, 28),
    motion: oneOf(v.motion, 'character.motion', CHARACTER_MOTIONS),
    lane: oneOf(v.lane, 'character.lane', CHARACTER_LANES, 'top'),
    every: num(v.every, 'character.every', 5, 600, 30),
    duration: num(v.duration, 'character.duration', 3, 60, 12),
  }
}

/** Checks an uploaded theme file and returns only what the engines know. */
export function parseTheme(text: string): ThemeConfig {
  if (Buffer.byteLength(text, 'utf8') > MAX_THEME_BYTES) {
    throw new ThemeError(`The file is too large (${MAX_THEME_BYTES / 1024} KB at most).`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new ThemeError('The file is not valid JSON.')
  }
  if (!isObject(raw)) throw new ThemeError('The file must be one JSON object.')
  if (raw.format !== THEME_FORMAT) throw new ThemeError(`format must be ${THEME_FORMAT}.`)
  if (typeof raw.key !== 'string' || !KEY.test(raw.key)) {
    throw new ThemeError('key must be 2 to 31 small letters, digits or dashes, like "christmas".')
  }
  const name = raw.name
  const en = typeof name === 'string' ? name : isObject(name) && typeof name.en === 'string' ? name.en : ''
  const ar = isObject(name) && typeof name.ar === 'string' ? name.ar : ''
  const clean = (s: string) => s.replace(/[\r\n\t<>]+/g, ' ').trim().slice(0, 40)
  if (!clean(en)) throw new ThemeError('name.en is missing.')
  const colors = raw.colors
  if (colors !== undefined && colors !== null && !isObject(colors)) throw new ThemeError('colors must be an object.')
  const config: ThemeConfig = {
    format: THEME_FORMAT,
    key: raw.key,
    name: { en: clean(en), ar: clean(ar) || clean(en) },
    colors: {},
    particles: particles(raw.particles),
    character: character(raw.character),
  }
  const dark = palette(isObject(colors) ? colors.dark : undefined, 'colors.dark')
  const light = palette(isObject(colors) ? colors.light : undefined, 'colors.light')
  if (dark) config.colors.dark = dark
  if (light) config.colors.light = light
  if (!dark && !light && !config.particles.length && !config.character) {
    throw new ThemeError('The theme is empty: add colors, particles or a character.')
  }
  return config
}

/**
 * The theme as text for the database, with every non-ASCII character written
 * as \uXXXX. An older MySQL default charset (utf8mb3) cannot store emoji, and
 * this way the table's charset does not matter.
 */
export function themeToStoredJson(config: ThemeConfig): string {
  return JSON.stringify(config).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

/** The theme's name for the list: no emoji (see [themeToStoredJson]). */
export function themeListName(config: ThemeConfig): string {
  return config.name.en.replace(/[\ud800-\udfff]/g, '').trim() || config.key
}

/* ---- The active theme (kept in memory: every page asks for it) ---------- */

export interface ActiveTheme {
  key: string
  revision: string
  config: ThemeConfig
}

let active: ActiveTheme | null = null

/** Re-reads the active theme. Called at boot and after every admin change. */
export async function refreshEventTheme(): Promise<void> {
  try {
    const row = await EventTheme.query().where('active', true).orderBy('id', 'desc').first()
    if (!row) {
      active = null
      return
    }
    const config = parseTheme(row.config)
    active = { key: row.key, revision: `${row.key}.${row.updatedAt?.toMillis() ?? 0}`, config }
  } catch {
    // Table not migrated yet, or a row from a newer format: no theme.
    active = null
  }
}

export function activeEventTheme(): ActiveTheme | null {
  return active
}

/** Makes [id] the theme everyone sees, or none when null. */
export async function setActiveEventTheme(id: number | null): Promise<void> {
  await EventTheme.query().where('active', true).update({ active: false })
  if (id !== null) {
    const row = await EventTheme.findOrFail(id)
    row.active = true
    await row.save()
  }
  await refreshEventTheme()
}

/* ---- Website: what a page's <head> gets -------------------------------- */

const CSS_VARS: Record<ColorKey, string> = {
  accent: '--accent',
  accentAlt: '--accent-dim',
  onAccent: '--on-accent',
  background: '--bg',
  surface: '--surface',
  surface2: '--surface-2',
  border: '--border',
  text: '--text',
  textDim: '--text-dim',
}

function cssFor(mode: 'dark' | 'light', colors: Palette | undefined): string {
  if (!colors) return ''
  const lines = COLOR_KEYS.filter((k) => colors[k]).map((k) => `${CSS_VARS[k]}:${colors[k]}`)
  return lines.length ? `html[data-theme='${mode}']{${lines.join(';')}}` : ''
}

export const EVENT_THEME_JS_VERSION = 1

/**
 * The colours (as CSS variables), the theme for the effects engine, and the
 * engine itself. Empty when no theme is active. Every value was checked by
 * [parseTheme]; the JSON is escaped so it cannot close the script tag.
 */
export function eventThemeHead(): string {
  const theme = active
  if (!theme) return ''
  const css = cssFor('dark', theme.config.colors.dark) + cssFor('light', theme.config.colors.light)
  const { particles: p, character: c, key } = theme.config
  const parts: string[] = []
  if (css) parts.push(`<style id="event-theme-colors">${css}</style>`)
  if (p.length || c) {
    const json = JSON.stringify({ key, particles: p, character: c })
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029')
    parts.push(`<script>window.EVENT_THEME=${json}</script>`)
    parts.push(`<script src="/js/event_theme.js?v=${EVENT_THEME_JS_VERSION}" defer></script>`)
  }
  return parts.join('\n')
}
