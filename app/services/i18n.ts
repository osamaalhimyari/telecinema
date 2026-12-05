import { readdirSync, readFileSync } from 'node:fs'
import app from '@adonisjs/core/services/app'

/**
 * Website translations (English / Arabic), like the app's language toggle.
 *
 * Strings live in resources/lang/<lang>/<namespace>.json and are addressed as
 * `<namespace>.<key>`, e.g. `common.groups`. Each feature owns its own
 * namespace file. Missing Arabic strings fall back to English, then the key.
 */

export const LANGS = ['en', 'ar'] as const
export type Lang = (typeof LANGS)[number]

let cache: Record<string, Record<string, string>> | null = null

function load(): Record<string, Record<string, string>> {
  if (cache && app.inProduction) return cache
  const out: Record<string, Record<string, string>> = {}
  for (const lang of LANGS) {
    const dict: Record<string, string> = {}
    const dir = app.makePath('resources/lang', lang)
    let files: string[] = []
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.json'))
    } catch {}
    for (const file of files) {
      const ns = file.replace(/\.json$/, '')
      try {
        const data = JSON.parse(readFileSync(`${dir}/${file}`, 'utf8')) as Record<string, string>
        for (const [k, v] of Object.entries(data)) dict[`${ns}.${k}`] = v
      } catch {}
    }
    out[lang] = dict
  }
  cache = out
  return out
}

export function normalizeLang(value: unknown): Lang {
  return value === 'ar' ? 'ar' : 'en'
}

/** The whole dictionary for a language (sent to the browser for page scripts). */
export function dictionary(lang: Lang): Record<string, string> {
  const all = load()
  return { ...all.en, ...all[lang] }
}

/** `t(key, { name: 'x' })` — `{name}` placeholders are filled in. */
export function translator(lang: Lang) {
  const dict = dictionary(lang)
  return (key: string, vars?: Record<string, unknown>) => {
    let s = dict[key] ?? key
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v))
    return s
  }
}
