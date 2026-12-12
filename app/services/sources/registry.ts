import { DateTime } from 'luxon'
import Source from '#models/source'
import ScraperSite from '#models/scraper_site'
import { loadScript, type SourceMeta } from '#services/sources/loader'

/*
|--------------------------------------------------------------------------
| Which sources exist, and what each one offers
|--------------------------------------------------------------------------
|
| Rows are read often and change only when an admin edits them, so they are
| cached briefly; every admin write calls `invalidateSources()`.
*/

const CACHE_MS = 60_000
let rowsCache: { at: number; rows: Source[] } | null = null
const sitesCache = new Map<string, { at: number; sites: SiteRow[] }>()

export interface SiteRow {
  id: number
  label: string | null
  url: string
}

/** Every source that is not deleted, in button order. */
export async function allSources(): Promise<Source[]> {
  if (rowsCache && Date.now() - rowsCache.at < CACHE_MS) return rowsCache.rows
  const rows = await Source.query().whereNull('deleted_at').orderBy('sort_order', 'asc').orderBy('id', 'asc')
  rowsCache = { at: Date.now(), rows }
  return rows
}

export async function findSource(key: string): Promise<Source | null> {
  return (await allSources()).find((s) => s.key === key) ?? null
}

/** Active mirror urls of [key] from `scraper_sites`, in try order. */
export async function activeSites(key: string): Promise<SiteRow[]> {
  const hit = sitesCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.sites
  const rows = await ScraperSite.query()
    .where('provider', key)
    .where('is_active', true)
    .orderBy('sort_order', 'asc')
    .orderBy('id', 'asc')
  const sites = rows.map((r) => ({ id: r.id, label: r.label, url: r.url }))
  sitesCache.set(key, { at: Date.now(), sites })
  return sites
}

export function invalidateSources(key?: string) {
  rowsCache = null
  if (key) sitesCache.delete(key)
  else sitesCache.clear()
}

/** What a source offers, merged from its row (admin) and its script (meta). */
export interface SourceInfo {
  key: string
  name: { en: string; ar: string }
  icon: string
  supports: ('movie' | 'series')[]
  kind: 'direct' | 'magnet'
  askName: boolean
  acceptsLink: boolean
  preload: boolean
  hasEpisodes: boolean
  hasResolve: boolean
}

export async function sourceInfo(row: Source): Promise<SourceInfo> {
  const mod = await loadScript(row.key, row.version)
  const meta: SourceMeta = mod.meta
  const kind = meta.kind === 'magnet' ? 'magnet' : 'direct'
  const supports: ('movie' | 'series')[] = []
  if (row.supportsMovies) supports.push('movie')
  if (row.supportsSeries) supports.push('series')
  return {
    key: row.key,
    name: { en: row.nameEn, ar: row.nameAr || row.nameEn },
    icon: row.icon || meta.icon || 'link',
    supports,
    kind,
    askName: meta.askName ?? kind === 'direct',
    acceptsLink: !!meta.acceptsLink,
    preload: !!meta.preload,
    hasEpisodes: typeof mod.episodes === 'function',
    hasResolve: typeof mod.resolve === 'function',
  }
}

/** Throttled health write: last OK time at most once a minute, every error. */
export async function recordHealth(key: string, error: string | null): Promise<void> {
  const row = await findSource(key)
  if (!row) return
  const now = DateTime.now()
  if (!error && row.lastOkAt && now.diff(row.lastOkAt).as('seconds') < 60 && !row.lastError) return
  try {
    const fresh = await Source.find(row.id)
    if (!fresh) return
    if (error) {
      fresh.lastError = error.slice(0, 500)
      fresh.lastErrorAt = now
    } else {
      fresh.lastOkAt = now
      fresh.lastError = null
    }
    await fresh.save()
    row.lastOkAt = fresh.lastOkAt
    row.lastError = fresh.lastError
  } catch {
    // Health is informational; never fail a request over it.
  }
}
