/*
|--------------------------------------------------------------------------
| Room events — chat and reactions stamped with the movie time
|--------------------------------------------------------------------------
|
| Every text chat message and reaction is stored with the room's playback
| position at that moment (`video_time`), so someone watching later can replay
| them at the same scenes. Writes are buffered in memory and inserted in
| batches (every ~2 s, or as soon as 50 rows are waiting). Each room keeps at
| most MAX_PER_ROOM of its newest events; older ones are pruned now and then.
|
*/

import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Room from '#models/room'

export type RoomEventKind = 'chat' | 'reaction'

interface PendingEvent {
  room_id: number
  user_id: number | null
  name: string
  kind: RoomEventKind
  body: string
  video_time: number
  episode_id: number | null
  created_at: string
}

const FLUSH_EVERY_MS = 2000
const FLUSH_AT_ROWS = 50
const MAX_PER_ROOM = 5000
/** Prune a room after this many new rows were written for it. */
const PRUNE_AFTER_INSERTS = 250

/** Room slug → its id and current episode, so the socket handlers never query. */
const refs = new Map<string, { roomId: number; episodeId: number | null }>()

let buffer: PendingEvent[] = []
let timer: ReturnType<typeof setTimeout> | null = null
let flushing: Promise<void> | null = null
const insertsSincePrune = new Map<number, number>()

/** Room id + current episode for a slug (cached). Null when the room does not exist. */
export async function roomRef(slug: string): Promise<{ roomId: number; episodeId: number | null } | null> {
  const cached = refs.get(slug)
  if (cached) return cached
  const room = await Room.findBy('slug', slug)
  if (!room) return null
  const ref = { roomId: room.id, episodeId: room.currentEpisodeId ?? null }
  refs.set(slug, ref)
  return ref
}

/** The room now plays another episode: new events are tagged with it. */
export function setRoomEpisode(slug: string, roomId: number, episodeId: number | null): void {
  refs.set(slug, { roomId, episodeId })
}

/** A room was deleted (or its slug freed): forget it and drop its unsaved events. */
export function forgetRoomEvents(slug: string): void {
  const ref = refs.get(slug)
  refs.delete(slug)
  if (ref) buffer = buffer.filter((e) => e.room_id !== ref.roomId)
}

/**
 * Queues one event. `videoTime` must be taken synchronously by the caller (the
 * room's server-side position at the moment of the message).
 */
export async function recordRoomEvent(
  slug: string,
  event: { userId: number | null; name: string; kind: RoomEventKind; body: string; videoTime: number }
): Promise<void> {
  const body = event.body.slice(0, 500)
  if (!body) return
  let ref: Awaited<ReturnType<typeof roomRef>>
  try {
    ref = await roomRef(slug)
  } catch {
    return
  }
  if (!ref) return
  buffer.push({
    room_id: ref.roomId,
    user_id: event.userId,
    name: (event.name || 'Anonymous').slice(0, 64),
    kind: event.kind,
    body,
    video_time: Number.isFinite(event.videoTime) ? Math.max(0, Math.round(event.videoTime * 1000) / 1000) : 0,
    episode_id: ref.episodeId,
    created_at: DateTime.now().toFormat('yyyy-MM-dd HH:mm:ss'),
  })
  if (buffer.length >= FLUSH_AT_ROWS) void flushRoomEvents()
  else scheduleFlush()
}

function scheduleFlush(): void {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    void flushRoomEvents()
  }, FLUSH_EVERY_MS)
  timer.unref?.()
}

/** Writes every buffered event now. Never throws. */
export async function flushRoomEvents(): Promise<void> {
  while (flushing) await flushing
  if (buffer.length === 0) return
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  const rows = buffer
  buffer = []
  flushing = (async () => {
    try {
      await db.table('room_events').multiInsert(rows)
    } catch {
      /* One bad row (e.g. a room deleted meanwhile) fails the whole batch on
         MySQL — retry row by row and drop only the bad ones. */
      for (const row of rows) {
        await db.table('room_events').insert(row).catch(() => {})
      }
    }
    for (const row of rows) {
      insertsSincePrune.set(row.room_id, (insertsSincePrune.get(row.room_id) ?? 0) + 1)
    }
    for (const [roomId, count] of insertsSincePrune) {
      if (count < PRUNE_AFTER_INSERTS) continue
      insertsSincePrune.delete(roomId)
      await pruneRoom(roomId).catch(() => {})
    }
  })()
  try {
    await flushing
  } finally {
    flushing = null
  }
  if (buffer.length >= FLUSH_AT_ROWS) void flushRoomEvents()
  else if (buffer.length > 0) scheduleFlush()
}

/** Keeps only the newest MAX_PER_ROOM events of a room. */
async function pruneRoom(roomId: number): Promise<void> {
  const cutoff = await db
    .from('room_events')
    .where('room_id', roomId)
    .orderBy('id', 'desc')
    .offset(MAX_PER_ROOM - 1)
    .limit(1)
    .select('id')
  const id = cutoff[0]?.id
  if (id === undefined || id === null) return
  await db.from('room_events').where('room_id', roomId).where('id', '<', id).delete()
}

/** Deletes every event of a room (its source changed) — stored and buffered. */
export async function clearRoomEvents(roomId: number): Promise<void> {
  buffer = buffer.filter((e) => e.room_id !== roomId)
  insertsSincePrune.delete(roomId)
  await db.from('room_events').where('room_id', roomId).delete().catch(() => {})
}

/** Deletes the events of one episode (the episode was deleted). */
export async function clearEpisodeEvents(roomId: number, episodeId: number): Promise<void> {
  buffer = buffer.filter((e) => !(e.room_id === roomId && e.episode_id === episodeId))
  await db.from('room_events').where('room_id', roomId).where('episode_id', episodeId).delete().catch(() => {})
}

/**
 * Events of a room's current episode between two movie times, ordered by
 * time — at most `limit` rows.
 */
export async function listRoomEvents(
  roomId: number,
  episodeId: number | null,
  from: number,
  to: number | null,
  limit = 500,
  afterId: number | null = null
): Promise<{ id: number; name: string; kind: string; body: string; videoTime: number }[]> {
  await flushRoomEvents()
  const q = db.from('room_events').where('room_id', roomId)
  if (afterId === null) q.where('video_time', '>=', from)
  else {
    // Paging: strictly after the last item already received (time, then id).
    q.where((w) => {
      w.where('video_time', '>', from).orWhere((x) => x.where('video_time', from).where('id', '>', afterId))
    })
  }
  if (to !== null) q.where('video_time', '<=', to)
  if (episodeId === null) q.whereNull('episode_id')
  else q.where('episode_id', episodeId)
  const rows = await q
    .orderBy('video_time', 'asc')
    .orderBy('id', 'asc')
    .limit(limit)
    .select('id', 'name', 'kind', 'body', 'video_time')
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    kind: String(r.kind),
    body: String(r.body),
    videoTime: Number(r.video_time),
  }))
}
