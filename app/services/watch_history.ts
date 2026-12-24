import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import Room from '#models/room'
import RoomEpisode from '#models/room_episode'

/*
|--------------------------------------------------------------------------
| Watch history
|--------------------------------------------------------------------------
|
| A small log of what each user watched (table `watch_history`): one row per
| user + group + title + episode. Rows carry their own copy of the names and
| no foreign keys, so they stay after the room is deleted. Watching the same
| thing again only updates `last_watched_at`.
|
| Written when a signed-in user joins a room and when the room moves to
| another episode. It never throws: the log must not break watching.
*/

const TABLE = 'watch_history'

/** The key a title is remembered under: its IMDb id, else its folded name. */
export function titleKey(name: string, imdbId?: string | null): string {
  const id = (imdbId ?? '').trim().toLowerCase()
  if (/^tt\d+$/.test(id)) return id
  const folded = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  return (folded || name.trim().toLowerCase() || '-').slice(0, 80)
}

/** Records that these users are watching what `slug` plays now. */
export async function recordWatch(slug: string, userIds: Iterable<number | null | undefined>): Promise<void> {
  try {
    const ids = [...new Set([...userIds].filter((id): id is number => typeof id === 'number' && id > 0))]
    if (ids.length === 0) return
    const room = await Room.findBy('slug', slug)
    if (!room || !room.name) return

    let episode = ''
    if (room.currentEpisodeId) {
      const current = await RoomEpisode.find(room.currentEpisodeId)
      episode = current?.title ?? ''
    }
    if (!episode) episode = room.episodeTitle ?? ''

    const now = DateTime.now().toSQL({ includeOffset: false })
    const rows = ids.map((userId) => ({
      user_id: userId,
      group_id: room.groupId ?? 0,
      title_key: titleKey(room.name, room.imdbId),
      episode: episode.slice(0, 120),
      title: room.name.slice(0, 160),
      first_watched_at: now,
      last_watched_at: now,
    }))
    await db
      .knexQuery()
      .table(TABLE)
      .insert(rows)
      .onConflict(['user_id', 'group_id', 'title_key', 'episode'])
      .merge(['last_watched_at', 'title'])
  } catch {
    /* A log only. */
  }
}

/**
 * The titles [userId] watched, most recent first, each title once (at most
 * [limit]). Only that user's own rows; names only.
 */
export async function watchedTitles(userId: number, limit = 20): Promise<string[]> {
  const rows = await db
    .from(TABLE)
    .where('user_id', userId)
    .select('title_key')
    .max('last_watched_at as last')
    .max('title as title')
    .groupBy('title_key')
    .orderBy('last', 'desc')
    .limit(Math.max(1, Math.min(50, limit)))
  return rows.map((r) => String(r.title ?? '').trim()).filter((t) => t.length > 0)
}
