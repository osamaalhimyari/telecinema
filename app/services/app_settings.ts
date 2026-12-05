import { mkdir, writeFile, unlink } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import encryption from '@adonisjs/core/services/encryption'
import AppSetting from '#models/app_setting'
import { findField, type SettingField } from '#services/settings_registry'

/**
 * Reads the project settings edited from the admin panel.
 *
 * All rows are held in memory and refreshed at most every 60 s (and right
 * after a save), so hot paths (socket chat, range requests) can read them
 * synchronously with `getSync`. Value order: saved row → env var → default.
 * Secrets are stored encrypted with APP_KEY and decrypted here.
 */

const TTL_MS = 60_000

let cache: Map<string, string | null> | null = null
let loadedAt = 0
let loading: Promise<void> | null = null

const k = (section: string, key: string) => `${section}.${key}`

async function load(): Promise<void> {
  if (loading) return loading
  loading = (async () => {
    try {
      const rows = await AppSetting.all()
      const next = new Map<string, string | null>()
      for (const row of rows) {
        let value = row.value
        if (row.isSecret && value) {
          const plain = encryption.decrypt<string>(value)
          value = typeof plain === 'string' ? plain : null
        }
        next.set(k(row.section, row.key), value)
      }
      cache = next
      loadedAt = Date.now()
    } catch {
      // Table missing (migration not run yet) or DB hiccup: keep fallbacks.
      cache = cache ?? new Map()
      loadedAt = Date.now()
    } finally {
      loading = null
    }
  })()
  return loading
}

function parse(field: SettingField, raw: string | null | undefined): unknown {
  if (raw === null || raw === undefined || raw === '') {
    if (field.env) {
      const fromEnv = process.env[field.env]
      if (fromEnv !== undefined && fromEnv !== '') return parse({ ...field, env: undefined }, fromEnv)
    }
    return field.default
  }
  switch (field.type) {
    case 'bool':
      return raw === 'true' || raw === '1'
    case 'number': {
      const n = Number(raw)
      return Number.isFinite(n) ? n : field.default
    }
    case 'list':
      return raw
        .split(/[\n,]/)
        .map((v) => v.trim())
        .filter(Boolean)
    default:
      return raw
  }
}

function resolve<T>(section: string, key: string): T {
  const field = findField(section, key)
  if (!field) throw new Error(`Unknown setting ${section}.${key}`)
  return parse(field, cache?.get(k(section, key))) as T
}

/** Current value (fresh within 60 s). */
export async function getSetting<T = unknown>(section: string, key: string): Promise<T> {
  if (!cache || Date.now() - loadedAt > TTL_MS) await load()
  return resolve<T>(section, key)
}

/**
 * Current value without waiting. Returns the cached value (or the env/default
 * fallback before the first load) and refreshes in the background when stale.
 */
export function getSettingSync<T = unknown>(section: string, key: string): T {
  if (!cache || Date.now() - loadedAt > TTL_MS) void load()
  return resolve<T>(section, key)
}

/** Raw stored value for the admin form (secrets never leave the server). */
export async function getStoredValue(section: string, key: string): Promise<string | null> {
  if (!cache || Date.now() - loadedAt > TTL_MS) await load()
  return cache?.get(k(section, key)) ?? null
}

/** Saves one value (null/empty clears it, falling back to env/default). */
export async function saveSetting(section: string, key: string, value: string | null): Promise<void> {
  const field = findField(section, key)
  if (!field) throw new Error(`Unknown setting ${section}.${key}`)
  const isSecret = field.type === 'secret'
  const stored = value === null || value === '' ? null : isSecret ? encryption.encrypt(value) : value
  await AppSetting.updateOrCreate({ section, key }, { section, key, value: stored, isSecret })
  await load()
}

/** Absolute path of an uploaded settings file, or null when none is saved. */
export function settingFilePath(section: string, key: string): string | null {
  const name = getSettingSync<string>(section, key)
  return name ? app.makePath('storage/settings', name) : null
}

/** Stores an uploaded settings file under storage/settings (never public). */
export async function saveSettingFile(section: string, key: string, contents: Buffer): Promise<void> {
  const dir = app.makePath('storage/settings')
  await mkdir(dir, { recursive: true })
  const name = `${section}-${key}.txt`
  await writeFile(app.makePath('storage/settings', name), contents, { mode: 0o600 })
  await saveSetting(section, key, name)
}

export async function clearSettingFile(section: string, key: string): Promise<void> {
  const path = settingFilePath(section, key)
  if (path) await unlink(path).catch(() => {})
  await saveSetting(section, key, null)
}

/** Loads the cache once at boot so the first sync reads see saved values. */
export function warmSettings(): Promise<void> {
  return load()
}
