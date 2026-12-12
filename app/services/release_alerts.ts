import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { publicBaseUrl } from '#services/access'
import { fcmSession, sendToTopic, topicRegistrations } from '#services/push'

/**
 * Release alerts for favorited titles, checked every 2 hours
 * (`start/scheduler.ts`):
 *
 * - series: TVmaze (`/lookup/shows?imdb=` → `/shows/{id}/episodes`); an
 *   episode whose `airstamp` is within the last 24 hours;
 * - movies: Cinemeta `released` (cinemas) and `dvdRelease` (digital) on today.
 *
 * Delivery uses FCM topics, one per title: before each run the server syncs
 * which device tokens are registered to which topic (`release_topic_subs`)
 * from favorites × group members × devices − the titles each user turned off
 * (`release_mutes`), then sends one message per alert to the title's topic.
 * Each alert is claimed in `release_alerts` (unique title + item) before
 * sending, so it goes out once, even with a restart or two processes (the
 * 24-hour window crosses midnight, so a per-day key would send it twice).
 * Text is English only.
 */

const TVMAZE = 'https://api.tvmaze.com'
const CINEMETA = 'https://v3-cinemeta.strem.io'
const WINDOW_HOURS = 24
/** TVmaze allows about 20 calls per 10 seconds. */
const TVMAZE_GAP_MS = 600
const SHOW_ID_TTL_DAYS = 7

/** Topics are global to the Firebase project: prefix with this server, so two servers sharing one project never mix. */
function topicPrefix(): string {
  return 'rel_' + createHash('sha1').update(publicBaseUrl() || 'local').digest('hex').slice(0, 6)
}

/** FCM topic of a title (allowed characters: letters, digits, -_.~%). */
export function releaseTopic(mediaId: string): string {
  return `${topicPrefix()}_${mediaId.replace(/[^a-zA-Z0-9_.~-]/g, '')}`
}

interface Followed {
  mediaId: string
  mediaType: 'movie' | 'series'
  name: string
  poster: string | null
}

/** Distinct favorited titles (any group), with a name and poster from the saved catalogue JSON. */
async function followedTitles(): Promise<Followed[]> {
  const rows = await db.from('favorites').select('media_id', 'media_type', 'payload').orderBy('id', 'desc')
  const seen = new Map<string, Followed>()
  for (const r of rows) {
    if (seen.has(r.media_id) || !/^tt\d+$/.test(r.media_id)) continue
    let media: Record<string, unknown> = {}
    try {
      media = JSON.parse(r.payload || '{}')
    } catch {}
    seen.set(r.media_id, {
      mediaId: r.media_id,
      mediaType: r.media_type === 'series' ? 'series' : 'movie',
      name: String(media.name || r.media_id),
      poster: typeof media.poster === 'string' && /^https:\/\//.test(media.poster) ? media.poster : null,
    })
  }
  return [...seen.values()]
}

/**
 * Brings the FCM topic registrations in line with who follows what: adds the
 * missing (token, topic) pairs and removes the stale ones (signed out, left
 * the group, unfavorited, turned off) — batched per topic.
 */
export async function syncReleaseTopics(session: { accessToken: string }) {
  const wanted = await db
    .from('favorites as f')
    .join('watch_group_members as m', 'm.group_id', 'f.group_id')
    .join('device_tokens as d', 'd.user_id', 'm.user_id')
    .leftJoin('release_mutes as x', (q) => q.on('x.user_id', 'm.user_id').andOn('x.media_id', 'f.media_id'))
    .whereNull('x.id')
    .distinct('d.token', 'f.media_id')
  const want = new Map<string, Set<string>>()
  for (const r of wanted) {
    if (!/^tt\d+$/.test(r.media_id)) continue
    const topic = releaseTopic(r.media_id)
    if (!want.has(topic)) want.set(topic, new Set())
    want.get(topic)!.add(r.token)
  }
  const have = new Map<string, Set<string>>()
  for (const r of await db.from('release_topic_subs').select('token', 'topic')) {
    if (!have.has(r.topic)) have.set(r.topic, new Set())
    have.get(r.topic)!.add(r.token)
  }
  let added = 0
  let removed = 0
  for (const topic of new Set([...want.keys(), ...have.keys()])) {
    const w = want.get(topic) ?? new Set<string>()
    const h = have.get(topic) ?? new Set<string>()
    const toAdd = [...w].filter((t) => !h.has(t))
    const toRemove = [...h].filter((t) => !w.has(t))
    if (toAdd.length) {
      const ok = await topicRegistrations(session, 'add', topic, toAdd)
      if (ok.length) await db.table('release_topic_subs').multiInsert(ok.map((token) => ({ token, topic })))
      added += ok.length
    }
    if (toRemove.length) {
      const ok = await topicRegistrations(session, 'remove', topic, toRemove)
      if (ok.length) await db.from('release_topic_subs').where('topic', topic).whereIn('token', ok).delete()
      removed += ok.length
    }
  }
  return { added, removed, topics: want.size }
}

interface Release {
  itemKey: string
  itemName: string | null
  image: string | null
  releasedAt: DateTime
}

const pad = (n: number) => String(n).padStart(2, '0')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.json()
}

/** IMDb id → TVmaze show id, cached a week (also "not on TVmaze"). */
async function tvmazeId(mediaId: string): Promise<number | null> {
  const row = await db.from('release_shows').where('media_id', mediaId).first()
  if (row && DateTime.fromJSDate(new Date(row.checked_at)) > DateTime.now().minus({ days: SHOW_ID_TTL_DAYS })) {
    return row.tvmaze_id
  }
  const show = await getJson(`${TVMAZE}/lookup/shows?imdb=${encodeURIComponent(mediaId)}`)
  await sleep(TVMAZE_GAP_MS)
  const id = show && Number.isInteger(show.id) ? show.id : null
  const values = { tvmaze_id: id, checked_at: new Date() }
  if (row) await db.from('release_shows').where('media_id', mediaId).update(values)
  else await db.table('release_shows').insert({ media_id: mediaId, ...values })
  return id
}

/** Episodes of a series that aired within the last 24 hours. */
async function seriesReleases(mediaId: string, now: DateTime): Promise<Release[]> {
  const id = await tvmazeId(mediaId)
  if (!id) return []
  const episodes = await getJson(`${TVMAZE}/shows/${id}/episodes`)
  await sleep(TVMAZE_GAP_MS)
  if (!Array.isArray(episodes)) return []
  const from = now.minus({ hours: WINDOW_HOURS })
  const out: Release[] = []
  for (const e of episodes) {
    const at = e?.airstamp ? DateTime.fromISO(e.airstamp) : null
    if (!at?.isValid || at > now || at <= from) continue
    const season = Number(e.season) || 0
    const number = Number(e.number) || 0
    out.push({
      itemKey: number ? `S${pad(season)}E${pad(number)}` : `ep-${e.id}`,
      itemName: e.name ? String(e.name) : null,
      image: e.image?.original || e.image?.medium || null,
      releasedAt: at,
    })
  }
  return out
}

/** A movie's cinema / digital release falling on today (UTC). */
async function movieReleases(mediaId: string, now: DateTime): Promise<Release[]> {
  const data = await getJson(`${CINEMETA}/meta/movie/${encodeURIComponent(mediaId)}.json`)
  const meta = data?.meta
  if (!meta) return []
  const today = now.toUTC().toISODate()
  const out: Release[] = []
  for (const [key, field, label] of [
    ['released', 'released', 'In cinemas'],
    ['digital', 'dvdRelease', 'Out on digital'],
  ] as const) {
    const at = meta[field] ? DateTime.fromISO(String(meta[field]), { zone: 'utc' }) : null
    if (at?.isValid && at.toISODate() === today) {
      out.push({ itemKey: key, itemName: label, image: meta.background || null, releasedAt: at })
    }
  }
  return out
}

function alertText(t: Followed, r: Release) {
  if (t.mediaType === 'series') {
    return {
      title: `New episode: ${t.name}`,
      body: `${r.itemKey}${r.itemName ? ` — ${r.itemName}` : ''} is out now.`,
    }
  }
  return { title: `${t.name} is out`, body: `${r.itemName ?? 'Released'} today.` }
}

let running = false

/**
 * The 2-hour job: sync topic registrations, find today's releases of
 * favorited titles, claim each one for today and send it to its topic.
 * Alerts are recorded (admin + app list) even when push is not configured.
 */
export async function checkReleases(now = DateTime.now()) {
  if (running) return { skipped: true }
  running = true
  const summary = { titles: 0, alerts: 0, sent: 0, sync: null as null | Record<string, number>, push: 'ok' as string }
  try {
    const session = await fcmSession()
    if (typeof session === 'string') summary.push = session
    else summary.sync = await syncReleaseTopics(session)

    const titles = await followedTitles()
    summary.titles = titles.length
    const day = now.toUTC().toISODate()!
    for (const t of titles) {
      let releases: Release[] = []
      try {
        releases = t.mediaType === 'series' ? await seriesReleases(t.mediaId, now) : await movieReleases(t.mediaId, now)
      } catch (error) {
        logger.warn({ err: error, mediaId: t.mediaId }, '[releases] lookup failed')
        continue
      }
      for (const r of releases) {
        // Claim: the unique (title, item) row makes this once.
        // Always a picture: the episode still, else the title's wide artwork, else its poster.
        const image =
          (r.image && /^https:\/\//.test(r.image) ? r.image : null) ||
          (/^tt\d{5,10}$/.test(t.mediaId) ? `https://images.metahub.space/background/medium/${t.mediaId}/img` : null) ||
          t.poster
        let id: number
        try {
          const [inserted] = await db
            .table('release_alerts')
            .insert({
              media_id: t.mediaId,
              media_type: t.mediaType,
              title: t.name.slice(0, 255),
              item_key: r.itemKey,
              item_name: r.itemName?.slice(0, 255) ?? null,
              image,
              released_at: r.releasedAt.toJSDate(),
              day,
              status: 'pending',
              created_at: new Date(),
            })
            .returning('id')
          id = typeof inserted === 'object' ? inserted.id : inserted
        } catch {
          continue // already notified
        }
        summary.alerts++
        let status = summary.push === 'ok' ? 'failed' : 'not_sent'
        let devices = 0
        if (typeof session !== 'string') {
          const topic = releaseTopic(t.mediaId)
          const c = await db.from('release_topic_subs').where('topic', topic).count('* as n').first()
          devices = Number(c?.n ?? 0)
          if (!devices) status = 'no_followers'
          else if (
            await sendToTopic(session, topic, alertText(t, r), {
              image,
              link: `${publicBaseUrl()}/title/${t.mediaType}/${t.mediaId}`,
              data: { type: 'release', mediaId: t.mediaId, mediaType: t.mediaType, ...(image ? { image } : {}) },
            })
          ) {
            status = 'sent'
            summary.sent++
          }
        }
        await db.from('release_alerts').where('id', id).update({ status, devices })
      }
    }
    logger.info(summary, '[releases] check done')
    return summary
  } finally {
    running = false
  }
}
