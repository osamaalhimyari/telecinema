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
| Which theme shows: the one switched on by hand in Admin → Themes; else the
| one whose dates ("Show from / until", UTC days) include today; else none.
|
| Format 1:
|
| {
|   "format": 1,
|   "key": "christmas",
|   "name": { "en": "Christmas", "ar": "..." },
|   "colors": { "dark": { "accent": "#e23b3b", ... }, "light": { ... } },
|   "particles": [ { "kind": "fall", "pictures": ["<svg ...>"],
|                    "count": 24, "size": [10, 22], "speed": [5, 12],
|                    "sway": 3, "spin": 0, "opacity": [0.4, 0.9] } ],
|   "character": { "frames": ["<svg ...>", "<svg ...>"], "fps": 8,
|                  "width": 30, "motion": "cross", "lane": "top",
|                  "every": 30, "duration": 12,
|                  "drops": { "pictures": ["<svg ...>"], "from": [0.1, 0.4], "size": 7 } },
|   "moreCharacters": [ { ...another character... } ]
| }
|
| A particle group is drawn from "pictures" (small SVGs) or from "glyphs"
| (characters, tinted with "colors"). A small particle is also slower and
| fainter, so the group looks deep. The character is one picture ("svg") or
| several ("frames") played at "fps" while it moves. With "drops" it lets one
| of the pictures fall, at a random moment of each visit, from the point
| "from" (a part of its own picture: [0, 0] top left, [1, 1] bottom right,
| drawn facing right); "size" is the picture's width in % of the character's.
| "moreCharacters" are up to 2 further characters, each with its own timing.
|
| Units: size in px; speed in % of the screen height per second; sway in % of
| the screen width; spin in degrees per second; width in % of the screen's
| shorter side; every and duration in seconds.
*/

export const THEME_FORMAT = 1
export const MAX_THEME_BYTES = 400 * 1024
export const MAX_SVG_CHARS = 80_000
/** One small particle picture. */
export const MAX_PICTURE_CHARS = 8_000
export const MAX_FRAMES = 12
export const MAX_MORE_CHARACTERS = 2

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
  pictures: string[]
  colors: string[]
  count: number
  size: [number, number]
  speed: [number, number]
  sway: number
  spin: number
  opacity: [number, number]
}

export interface ThemeDrops {
  pictures: string[]
  from: [number, number]
  size: number
}

export interface ThemeCharacter {
  frames: string[]
  fps: number
  width: number
  motion: (typeof CHARACTER_MOTIONS)[number]
  lane: (typeof CHARACTER_LANES)[number]
  every: number
  duration: number
  drops?: ThemeDrops
}

export interface ThemeConfig {
  format: number
  key: string
  name: { en: string; ar: string }
  colors: { dark?: Palette; light?: Palette }
  particles: ThemeParticles[]
  character: ThemeCharacter | null
  moreCharacters: ThemeCharacter[]
}

/** A theme file the admin must fix; the message names the field. */
export class ThemeError extends Error {}

const HEX = /^#[0-9a-fA-F]{6}$/
const KEY = /^[a-z0-9][a-z0-9-]{1,30}$/

/** Things an SVG picture never needs, and that must never reach a page. */
const SVG_FORBIDDEN: [RegExp, string][] = [
  [/<\s*script/i, 'a <script>'],
  [/<\s*foreignObject/i, 'a <foreignObject>'],
  [/<\s*(iframe|object|embed|image|style|link|meta|a|filter|mask|use)\b/i, 'an <image>, <style>, <a>, <filter>, <mask>, <use> or embedded page'],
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
    const pictures: string[] = []
    // An empty list means "none" (that is how a glyph group is stored).
    if (p.pictures !== undefined && p.pictures !== null && !(Array.isArray(p.pictures) && !p.pictures.length)) {
      if (!Array.isArray(p.pictures) || p.pictures.length > 8) {
        throw new ThemeError(`${f}.pictures must list 1 to 8 small SVG pictures.`)
      }
      for (const [j, picture] of p.pictures.entries()) {
        pictures.push(svgPicture(picture, `${f}.pictures[${j}]`, MAX_PICTURE_CHARS))
      }
    }
    const glyphs = pictures.length ? [] : p.glyphs
    if (!pictures.length && (!Array.isArray(glyphs) || glyphs.length < 1 || glyphs.length > 8)) {
      throw new ThemeError(`${f} needs pictures (small SVGs) or glyphs (1 to 8 characters, like ["❄"]).`)
    }
    for (const [j, g] of (glyphs as unknown[]).entries()) {
      if (typeof g !== 'string' || !g.trim() || g.length > 8 || /[<>&\s]/.test(g)) {
        throw new ThemeError(`${f}.glyphs[${j}] must be one character or emoji.`)
      }
    }
    return {
      kind: oneOf(p.kind, `${f}.kind`, PARTICLE_KINDS),
      glyphs: glyphs as string[],
      pictures,
      colors: hexList(p.colors, `${f}.colors`, 6),
      count: Math.round(num(p.count, `${f}.count`, 1, 60)),
      size: range(p.size, `${f}.size`, 2, 96, [10, 22]),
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

/** One plain SVG picture: shapes only, nothing that could run or load. */
function svgPicture(v: unknown, field: string, maxChars: number): string {
  const svg = typeof v === 'string' ? v.trim() : ''
  if (!svg) throw new ThemeError(`${field} is missing (the picture, as SVG text).`)
  if (svg.length > maxChars) throw new ThemeError(`${field} is too large (${maxChars} characters at most).`)
  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>\s*$/i.test(svg)) {
    throw new ThemeError(`${field} must start with <svg and end with </svg>.`)
  }
  if (!/viewBox\s*=\s*["'][-\d.\s,]+["']/i.test(svg)) throw new ThemeError(`${field} needs a viewBox.`)
  // The SVG namespace is the one address a picture may name.
  const body = svg.replace(/\sxmlns(:[a-z]+)?\s*=\s*(["'])http:\/\/www\.w3\.org\/[a-z0-9/]+\2/gi, '')
  for (const [pattern, what] of SVG_FORBIDDEN) {
    if (pattern.test(body)) throw new ThemeError(`${field} must be a plain picture: it has ${what}.`)
  }
  return svg
}

/** What a character lets fall: one of the pictures, from a point of its own. */
function drops(v: unknown, f: string): ThemeDrops | undefined {
  if (v === undefined || v === null) return undefined
  if (!isObject(v)) throw new ThemeError(`${f} must be an object.`)
  if (!Array.isArray(v.pictures) || v.pictures.length < 1 || v.pictures.length > 8) {
    throw new ThemeError(`${f}.pictures must list 1 to 8 small SVG pictures.`)
  }
  const from = v.from
  if (from !== undefined && from !== null && (!Array.isArray(from) || from.length !== 2)) {
    throw new ThemeError(`${f}.from must be two numbers from 0 to 1, like [0.1, 0.4].`)
  }
  return {
    pictures: v.pictures.map((p, i) => svgPicture(p, `${f}.pictures[${i}]`, MAX_PICTURE_CHARS)),
    from: Array.isArray(from)
      ? [num(from[0], `${f}.from[0]`, 0, 1), num(from[1], `${f}.from[1]`, 0, 1)]
      : [0.5, 0.5],
    size: num(v.size, `${f}.size`, 2, 50, 8),
  }
}

function character(v: unknown, f = 'character'): ThemeCharacter | null {
  if (v === undefined || v === null) return null
  if (!isObject(v)) throw new ThemeError(`${f} must be an object.`)
  let frames: string[]
  if (v.frames !== undefined && v.frames !== null) {
    if (!Array.isArray(v.frames) || v.frames.length < 1 || v.frames.length > MAX_FRAMES) {
      throw new ThemeError(`${f}.frames must list 1 to ${MAX_FRAMES} SVG pictures.`)
    }
    frames = v.frames.map((frame, i) => svgPicture(frame, `${f}.frames[${i}]`, MAX_SVG_CHARS))
    const box = (svg: string) => /viewBox\s*=\s*["']([^"']+)["']/i.exec(svg)?.[1].trim().split(/[\s,]+/).join(' ')
    if (frames.some((frame) => box(frame) !== box(frames[0]))) {
      throw new ThemeError(`${f}.frames must all have the same viewBox.`)
    }
  } else {
    frames = [svgPicture(v.svg, `${f}.svg`, MAX_SVG_CHARS)]
  }
  const out: ThemeCharacter = {
    frames,
    fps: num(v.fps, `${f}.fps`, 1, 20, 8),
    width: num(v.width, `${f}.width`, 8, 100, 28),
    motion: oneOf(v.motion, `${f}.motion`, CHARACTER_MOTIONS),
    lane: oneOf(v.lane, `${f}.lane`, CHARACTER_LANES, 'top'),
    every: num(v.every, `${f}.every`, 5, 600, 30),
    duration: num(v.duration, `${f}.duration`, 3, 60, 12),
  }
  const falling = drops(v.drops, `${f}.drops`)
  if (falling) out.drops = falling
  return out
}

function moreCharacters(v: unknown): ThemeCharacter[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > MAX_MORE_CHARACTERS) {
    throw new ThemeError(`moreCharacters must be a list of at most ${MAX_MORE_CHARACTERS} characters.`)
  }
  return v.map((c, i) => {
    const made = character(c, `moreCharacters[${i}]`)
    if (!made) throw new ThemeError(`moreCharacters[${i}] must be an object.`)
    return made
  })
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
    moreCharacters: moreCharacters(raw.moreCharacters),
  }
  const dark = palette(isObject(colors) ? colors.dark : undefined, 'colors.dark')
  const light = palette(isObject(colors) ? colors.light : undefined, 'colors.light')
  if (dark) config.colors.dark = dark
  if (light) config.colors.light = light
  if (!dark && !light && !config.particles.length && !config.character && !config.moreCharacters.length) {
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
  /** True when it shows because of its dates, not switched on by hand. */
  scheduled: boolean
}

/** The theme switched on by hand, if any. */
let manual: ActiveTheme | null = null
/** The themes with dates, the latest start first. */
let planned: { from: string; to: string; theme: ActiveTheme }[] = []

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** [v] as a real day (YYYY-MM-DD), or null. */
export function themeDay(v: unknown): string | null {
  if (typeof v !== 'string' || !DAY.test(v)) return null
  const date = new Date(`${v}T00:00:00Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== v ? null : v
}

/** Today in UTC, as YYYY-MM-DD: the days of a schedule are UTC days. */
export function themeToday(): string {
  return new Date().toISOString().slice(0, 10)
}

function loaded(row: EventTheme, scheduled: boolean): ActiveTheme | null {
  try {
    const config = parseTheme(row.config)
    return { key: row.key, revision: `${row.key}.${row.updatedAt?.toMillis() ?? 0}`, config, scheduled }
  } catch {
    // A row from a newer format: not shown.
    return null
  }
}

/** Re-reads the themes that can show. Called at boot and after every admin change. */
export async function refreshEventTheme(): Promise<void> {
  try {
    const row = await EventTheme.query().where('active', true).orderBy('id', 'desc').first()
    manual = row ? loaded(row, false) : null
  } catch {
    // Table not migrated yet: no theme.
    manual = null
  }
  try {
    const rows = await EventTheme.query()
      .whereNotNull('starts_on')
      .whereNotNull('ends_on')
      .orderBy('starts_on', 'desc')
      .orderBy('id', 'desc')
    planned = []
    for (const scheduledRow of rows) {
      const from = themeDay(scheduledRow.startsOn)
      const to = themeDay(scheduledRow.endsOn)
      const theme = from && to ? loaded(scheduledRow, true) : null
      if (from && to && theme) planned.push({ from, to, theme })
    }
  } catch {
    // The schedule columns are not migrated yet: no schedule.
    planned = []
  }
}

/**
 * The theme everyone sees on [today]: the one switched on by hand, else the
 * one whose dates include today (of several, the one that started last).
 */
export function activeEventTheme(today: string = themeToday()): ActiveTheme | null {
  if (manual) return manual
  for (const plan of planned) {
    if (plan.from <= today && today <= plan.to) return plan.theme
  }
  return null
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

export const EVENT_THEME_JS_VERSION = 3

/**
 * The effects of theme [revision] as a small script (window.EVENT_THEME=...),
 * or null when that is not the active theme. Served from its own address so a
 * browser downloads the pictures once per theme, not with every page.
 */
export function eventThemeScript(revision: string): string | null {
  const theme = activeEventTheme()
  if (!theme || theme.revision !== revision) return null
  const { particles: p, character: c, moreCharacters: more, key } = theme.config
  const json = JSON.stringify({ key, particles: p, character: c, moreCharacters: more })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  return `window.EVENT_THEME=${json}`
}

/**
 * The colours (as CSS variables) and the two scripts of the effects: the
 * theme's data and the engine. Empty when no theme is active. Every value was
 * checked by [parseTheme].
 */
export function eventThemeHead(): string {
  const theme = activeEventTheme()
  if (!theme) return ''
  const css = cssFor('dark', theme.config.colors.dark) + cssFor('light', theme.config.colors.light)
  const { particles: p, character: c, moreCharacters: more } = theme.config
  const parts: string[] = []
  if (css) parts.push(`<style id="event-theme-colors">${css}</style>`)
  if (p.length || c || more.length) {
    parts.push(`<script src="/theme-effects.js?v=${encodeURIComponent(theme.revision)}" defer></script>`)
    parts.push(`<script src="/js/event_theme.js?v=${EVENT_THEME_JS_VERSION}" defer></script>`)
  }
  return parts.join('\n')
}
