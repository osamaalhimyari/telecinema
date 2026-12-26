/**
 * The scheduled health check of the link sources: every few hours each
 * switched-on source is asked to find one well-known title (set in Settings).
 * The answer lands in the source's own "OK / Last error" fields, which the
 * admin Sources page already shows. A source that worked last time and fails
 * now is a break: the people named in Settings get one notification for it.
 */
import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import Source from '#models/source'
import User from '#models/user'
import { getSetting } from '#services/app_settings'
import { sendToUsers } from '#services/push'
import { SourceError } from '#services/sources/errors'
import { queryFrom, runSource } from '#services/sources/runner'
import { invalidateSources } from '#services/sources/registry'

export interface HealthResult {
  key: string
  name: string
  ok: boolean
  error: string | null
  ms: number
  /** True when it worked at the check before and fails now. */
  broke: boolean
}

type Runner = (key: string, query: ReturnType<typeof queryFrom>) => Promise<unknown>

/** Nothing found for a title everybody has means the script no longer reads the site. */
function empty(data: unknown): boolean {
  if (data === null || data === undefined) return true
  if (Array.isArray(data)) return data.length === 0
  if (typeof data === 'object') {
    const lists = Object.values(data as object).filter(Array.isArray) as unknown[][]
    return lists.length > 0 && lists.every((l) => l.length === 0)
  }
  return false
}

let running: Promise<HealthResult[]> | null = null
let lastRunAt = 0

export function lastSourceCheckAt(): number {
  return lastRunAt
}

export async function checkSources(run: Runner = (key, q) => runSource(key, 'find', q)): Promise<HealthResult[]> {
  running ??= (async () => {
    try {
      const movie = queryFrom({
        title: await getSetting<string>('source_health', 'movie_title'),
        year: await getSetting<string>('source_health', 'movie_year'),
        imdbId: await getSetting<string>('source_health', 'movie_imdb'),
        type: 'movie',
      })
      const series = queryFrom({
        title: await getSetting<string>('source_health', 'series_title'),
        imdbId: await getSetting<string>('source_health', 'series_imdb'),
        type: 'series',
        season: 1,
        episode: 1,
      })
      const rows = (await Source.query().where('is_active', true).orderBy('sort_order', 'asc')).filter((r) => !r.deletedAt)
      const results: HealthResult[] = []
      // One after the other: the sources are other people's sites.
      for (const row of rows) {
        const wasOk = !row.lastError
        const started = Date.now()
        let error: string | null = null
        try {
          const found = await run(row.key, row.supportsMovies ? movie : series)
          if (empty(found)) error = 'health check: nothing found for the test title'
        } catch (e) {
          error = `health check: ${e instanceof SourceError ? e.key : ((e as Error)?.message ?? String(e))}`.slice(0, 500)
        }
        const fresh = await Source.find(row.id)
        if (fresh) {
          const now = DateTime.now()
          if (error) {
            fresh.lastError = error
            fresh.lastErrorAt = now
          } else {
            fresh.lastError = null
            fresh.lastOkAt = now
          }
          await fresh.save()
          invalidateSources(row.key)
        }
        results.push({ key: row.key, name: row.nameEn, ok: !error, error, ms: Date.now() - started, broke: wasOk && !!error })
      }
      lastRunAt = Date.now()
      await alertBroken(results.filter((r) => r.broke))
      return results
    } finally {
      running = null
    }
  })()
  return running
}

/** One notification for the sources that just broke, to the accounts named in Settings. */
async function alertBroken(broken: HealthResult[]) {
  if (!broken.length) return
  logger.warn({ sources: broken.map((b) => `${b.key}: ${b.error}`) }, '[source health] sources stopped working')
  const emails = ((await getSetting<string[]>('source_health', 'alert_emails')) ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean)
  if (!emails.length) return
  const users = await User.query().whereIn('email', emails)
  if (!users.length) return
  const names = broken.map((b) => b.name).join(', ')
  await sendToUsers(
    users.map((u) => u.id),
    (lang) =>
      lang === 'ar'
        ? { title: 'مصدر توقف عن العمل', body: `${names}: افتح لوحة الإدارة ← Sources.` }
        : { title: 'A source stopped working', body: `${names}: open Admin → Sources.` },
    { link: '/admin/sources', data: { kind: 'source_health' } }
  ).catch((e) => logger.warn({ err: e }, '[source health] alert not sent'))
}

/** Called every few minutes by the scheduler: runs the check when its period has passed. */
export async function runDueSourceCheck(now = Date.now()): Promise<boolean> {
  if (!(await getSetting<boolean>('source_health', 'enabled'))) return false
  const hours = Number(await getSetting<number>('source_health', 'every_hours')) || 12
  if (lastRunAt && now - lastRunAt < hours * 3_600_000) return false
  await checkSources()
  return true
}

/** For tests. */
export function resetSourceHealth() {
  lastRunAt = 0
  running = null
}
