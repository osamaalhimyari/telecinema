import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import type { HttpContext } from '@adonisjs/core/http'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import Room from '#models/room'
import RoomEpisode from '#models/room_episode'
import type User from '#models/user'
import { apiUser, findRoomForUser } from '#services/access'
import { canDo, type RoomAction } from '#services/room_permissions'
import { videoExtensions, videoSizeLimit } from '#services/upload_limits'
import { getJob, startUrlDownload } from '#services/video_downloader'
import { removeVideoFile } from '#services/video_store'
import { isYoutubeUrl } from '#services/youtube_downloader'
import { directVideoUrl } from '#services/drive_link'
import { isTelegramUrl, resolveTelegramPost, TelegramError } from '#services/telegram_resolver'
import { getSetting } from '#services/app_settings'
import { releaseRoomSource, removeEpisodeFiles, unlinkSubtitleIfUnused } from '#services/room_remover'
import { clearEpisodeEvents, flushRoomEvents, setRoomEpisode } from '#services/room_events'
import { removeHls } from '#services/hls_transcoder'
import { botSay, episodeSwitched, episodesChanged, roomPosition, roomVideoReady } from '#start/socket'

/** Room types whose video is a file on the server — the only ones that can hold episodes. */
const SERIES_ROOM_TYPES = ['upload', 'download', 'local']
const TITLE_MAX = 120

type Ctx = HttpContext
const fail = (ctx: Ctx, status: number, message: string) =>
  ctx.response.status(status).json({ success: false, message })

/**
 * One change at a time per room (creating episode #1, numbering a new
 * episode, switching), so two parallel requests can't number two "#1"s.
 */
const roomLocks = new Map<number, Promise<unknown>>()
async function withRoomLock<T>(roomId: number, fn: () => Promise<T>): Promise<T> {
  const prev = roomLocks.get(roomId) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  roomLocks.set(roomId, next)
  try {
    return await next
  } finally {
    if (roomLocks.get(roomId) === next) roomLocks.delete(roomId)
  }
}

function cleanTitle(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX) : ''
}

/** Unique, never-reused, non-dot filename for a new episode video. */
function episodeFilename(room: Room, ext: string): string {
  return `${room.slug}-ep-${randomUUID().slice(0, 12)}.${(ext || 'mp4').toLowerCase()}`
}

/**
 * Turns a plain room into a series the first time an extra episode is added:
 * its current video becomes episode #1 (title = the room's episode title, or
 * its name for a room made before rooms had one), and the replay
 * events recorded so far are moved to that episode. Call inside the room lock.
 */
async function ensureFirstEpisode(room: Room): Promise<void> {
  await room.refresh()
  if (room.currentEpisodeId) return
  const existing = await RoomEpisode.query().where('room_id', room.id).orderBy('position', 'asc').first()
  if (existing) {
    room.currentEpisodeId = existing.id
    await room.save()
    setRoomEpisode(room.slug, room.id, existing.id)
    return
  }
  const first = await RoomEpisode.create({
    roomId: room.id,
    position: 1,
    title: (room.episodeTitle || room.name).slice(0, TITLE_MAX) || 'Episode 1',
    videoFilename: room.videoFilename || null,
    subtitleFilename: room.subtitleFilename ?? null,
    lastPosition: room.lastPosition ?? null,
  })
  room.currentEpisodeId = first.id
  await room.save()
  setRoomEpisode(room.slug, room.id, first.id)
  await flushRoomEvents()
  await db
    .from('room_events')
    .where('room_id', room.id)
    .whereNull('episode_id')
    .update({ episode_id: first.id })
    .catch(() => {})
}

/**
 * The episode number in a video's title, as `season:episode` (`S1E2 (Name)`,
 * `Show — S01E02`, `E3`); null when the title has none.
 */
export function episodeKey(title: string | null | undefined): string | null {
  const t = String(title ?? '')
  const full = /(?:^|[^a-z0-9])s(\d{1,3})\s*[-. ]?\s*e(\d{1,4})(?!\d)/i.exec(t)
  if (full) return `${Number(full[1])}:${Number(full[2])}`
  const short = /^\s*e(\d{1,4})(?!\d)/i.exec(t)
  return short ? `0:${Number(short[1])}` : null
}

/**
 * Link downloads now running, by room, with the episode number each one is
 * for: two people (or two phones at the end of an episode) cannot download
 * the same episode twice. Different episodes may download together.
 */
const adding = new Map<number, { jobId: string; key: string }[]>()

/** True while a download of episode [key] runs in the room. No `await` here. */
function addRunning(roomId: number, key: string): boolean {
  const running = (adding.get(roomId) ?? []).filter((j) => getJob(j.jobId)?.status === 'downloading')
  if (running.length) adding.set(roomId, running)
  else adding.delete(roomId)
  return running.some((j) => j.key === key)
}

/**
 * Settings → Uploads & downloads → "Videos kept in a room": after a video was
 * added, deletes the oldest ones over the limit. Only videos before the one
 * now playing go (never the current one, never one still ahead), and Moby
 * says so in the chat. Call inside the room lock.
 */
async function trimOldEpisodes(room: Room): Promise<string[]> {
  const keep = Number(await getSetting<number>('uploads', 'keep_videos'))
  if (!Number.isFinite(keep) || keep <= 0) return []
  await room.refresh()
  const removed: string[] = []
  for (;;) {
    const rows = await RoomEpisode.query().where('room_id', room.id).orderBy('position', 'asc').orderBy('id', 'asc')
    if (rows.length <= keep) break
    const current = rows.find((e) => e.id === room.currentEpisodeId)
    const oldest = rows[0]
    if (!current || oldest.id === current.id || oldest.position >= current.position) break
    await deleteEpisode(room, oldest)
    removed.push(oldest.title)
  }
  return removed
}

/** Adds an episode whose file is already in storage/videos. */
async function addEpisode(room: Room, title: string, videoFilename: string): Promise<RoomEpisode> {
  let removed: string[] = []
  const episode = await withRoomLock(room.id, async () => {
    await ensureFirstEpisode(room)
    const last = await RoomEpisode.query().where('room_id', room.id).orderBy('position', 'desc').first()
    const position = (last?.position ?? 0) + 1
    const created = await RoomEpisode.create({
      roomId: room.id,
      position,
      title: title || `Episode ${position}`,
      videoFilename,
      subtitleFilename: null,
      lastPosition: null,
    })
    removed = await trimOldEpisodes(room).catch(() => [])
    return created
  })
  episodesChanged(room.slug)
  if (removed.length) {
    const names = removed.join(', ')
    botSay(room.slug, `Removed old videos to save space: ${names} · حذفت الفيديوهات القديمة لتوفير المساحة: ${names}`)
  }
  return episode
}

/**
 * Makes `episode` the room's current one (saving where the outgoing episode
 * stopped). Call inside the room lock; announce with `announceSwitch`.
 */
async function switchToEpisode(room: Room, episode: RoomEpisode, saveOutgoing = true): Promise<void> {
  if (saveOutgoing && room.currentEpisodeId) {
    const live = roomPosition(room.slug)
    const position = live ?? (room.lastPosition === null ? null : Number(room.lastPosition))
    await RoomEpisode.query()
      .where('room_id', room.id)
      .where('id', room.currentEpisodeId)
      .update({
        last_position: position === null ? null : Math.max(0, Math.round(position)),
        subtitle_filename: room.subtitleFilename ?? null,
      })
  }
  room.videoFilename = episode.videoFilename ?? ''
  room.subtitleFilename = episode.subtitleFilename ?? null
  room.subtitleOffset = 0
  room.currentEpisodeId = episode.id
  room.lastPosition = episode.lastPosition === null ? null : Number(episode.lastPosition)
  await room.save()
  // The HLS cache is per room slug — it must be rebuilt for the new file.
  await removeHls(room.slug).catch(() => {})
}

function announceSwitch(room: Room, episode: RoomEpisode): void {
  episodeSwitched(room.slug, {
    roomId: room.id,
    episodeId: episode.id,
    title: episode.title,
    position: room.lastPosition === null ? 0 : Number(room.lastPosition),
    videoFilename: room.videoFilename || null,
    subtitleFilename: room.subtitleFilename ?? null,
    subtitleWeight: room.subtitleWeight ?? 500,
    subtitleSize: room.subtitleSize ?? 28,
  })
}

/** Deletes an episode row and its files, then closes the gap in the numbering. Inside the room lock. */
async function deleteEpisode(room: Room, episode: RoomEpisode): Promise<void> {
  await episode.delete()
  await removeEpisodeFiles(episode, room)
  await clearEpisodeEvents(room.id, episode.id)
  const rows = await RoomEpisode.query().where('room_id', room.id).orderBy('position', 'asc').orderBy('id', 'asc')
  for (const [i, row] of rows.entries()) {
    if (row.position !== i + 1) await RoomEpisode.query().where('id', row.id).update({ position: i + 1 })
  }
}

function serializeEpisode(ep: RoomEpisode, currentId: number | null) {
  return {
    id: ep.id,
    position: ep.position,
    title: ep.title,
    isCurrent: ep.id === currentId,
    lastPosition: ep.lastPosition === null || ep.lastPosition === undefined ? null : Number(ep.lastPosition),
  }
}

/**
 * Series rooms: episodes added one at a time (upload a file, or download it
 * from a link), renamed / reordered / deleted, and switched to. Reading needs
 * membership; changes need a room manager (creator or group owner). Switching
 * is open to every member, except in a host-only room.
 *
 * Every response follows the `{ success, message?, data? }` envelope.
 */
export default class RoomEpisodesApiController {
  private async load(ctx: Ctx): Promise<{ user: User; room: Room } | null> {
    const user = apiUser(ctx)
    if (!user) {
      fail(ctx, 401, 'unauthenticated')
      return null
    }
    const room = await findRoomForUser(String(ctx.params.slug), user)
    if (!room) {
      fail(ctx, 404, 'room_not_found')
      return null
    }
    return { user, room }
  }

  /** The room, when the caller may do [action] in it (the creator, or a member the creator allowed). */
  private async loadManaged(ctx: Ctx, action: RoomAction): Promise<{ user: User; room: Room } | null> {
    const found = await this.load(ctx)
    if (!found) return null
    if (!(await canDo(found.user, found.room, action))) {
      fail(ctx, 403, 'no_permission')
      return null
    }
    return found
  }

  private async episodeOf(room: Room, id: unknown): Promise<RoomEpisode | null> {
    const n = Number(id)
    if (!Number.isInteger(n) || n <= 0) return null
    return RoomEpisode.query().where('room_id', room.id).where('id', n).first()
  }

  private async list(room: Room) {
    const rows = await RoomEpisode.query().where('room_id', room.id).orderBy('position', 'asc').orderBy('id', 'asc')
    const currentId = room.currentEpisodeId ?? null
    return { currentEpisodeId: currentId, items: rows.map((r) => serializeEpisode(r, currentId)) }
  }

  /** GET /api/rooms/:slug/episodes */
  async index(ctx: Ctx) {
    const found = await this.load(ctx)
    if (!found) return
    return ctx.response.json({ success: true, data: await this.list(found.room) })
  }

  /**
   * POST /api/rooms/:slug/episodes — multipart `video` + `title`, or JSON
   * `{ title, videoUrl }` (downloaded in the background; poll the returned
   * `jobId` on GET /api/rooms/download/:jobId — `episodeId` is set when done).
   */
  async store(ctx: Ctx) {
    const found = await this.loadManaged(ctx, 'add')
    if (!found) return
    const { room } = found
    if (!SERIES_ROOM_TYPES.includes(room.roomType)) return fail(ctx, 422, 'episodes_not_supported')

    const title = cleanTitle(ctx.request.input('title'))
    const video = ctx.request.file('video', {
      size: await videoSizeLimit(),
      extnames: await videoExtensions(),
    })

    // ---- upload ----------------------------------------------------------
    if (video) {
      if (!video.isValid) {
        return fail(ctx, 422, video.errors[0]?.message ?? 'The uploaded file is not a supported video.')
      }
      const filename = episodeFilename(room, video.extname || 'mp4')
      try {
        await video.move(app.makePath('storage/videos'), { name: filename, overwrite: false })
      } catch {
        return fail(ctx, 500, 'The video could not be saved. Please try again.')
      }
      try {
        const episode = await addEpisode(room, title, filename)
        await room.refresh()
        return ctx.response.json({
          success: true,
          data: { episode: serializeEpisode(episode, room.currentEpisodeId ?? null) },
        })
      } catch {
        await unlink(app.makePath('storage/videos', filename)).catch(() => {})
        return fail(ctx, 500, 'episode_save_failed')
      }
    }

    // ---- download from a link -------------------------------------------
    const videoUrl = typeof ctx.request.input('videoUrl') === 'string' ? directVideoUrl(ctx.request.input('videoUrl').trim()) : ''
    if (!videoUrl) return fail(ctx, 422, 'Please choose a video file or paste a link.')
    if (isYoutubeUrl(videoUrl)) return fail(ctx, 422, 'episode_link_unsupported')
    let downloadUrl = videoUrl
    if (isTelegramUrl(videoUrl)) {
      if (!(await getSetting<boolean>('telegram', 'enabled'))) return fail(ctx, 422, 'telegram_disabled')
      try {
        downloadUrl = await resolveTelegramPost(videoUrl)
      } catch (error) {
        return fail(ctx, 422, error instanceof TelegramError ? error.message : 'telegram_resolve_failed')
      }
    }

    // One link download at a time in a room, and never an episode the room
    // already has: at the end of an episode several phones ask for the next
    // one together, and only the first is taken.
    const wanted = episodeKey(title)
    if (wanted) {
      const rows = await RoomEpisode.query().where('room_id', room.id).select('title')
      const have = rows.length ? rows.map((r) => r.title) : [room.episodeTitle ?? room.name]
      if (have.some((t) => episodeKey(t) === wanted)) return fail(ctx, 409, 'episode_exists')
    }

    const roomId = room.id
    // From this check to `adding.set` below nothing is awaited, so two
    // requests arriving together cannot both pass it.
    if (wanted && addRunning(roomId, wanted)) return fail(ctx, 409, 'episode_adding')
    try {
      const jobId = startUrlDownload({
        name: title ? `${room.name} — ${title}` : room.name,
        password: null,
        url: downloadUrl,
        deviceId: ctx.request.header('x-device-id') ?? null,
        groupId: room.groupId,
        createdBy: found.user.id,
        finish: async (file) => {
          // The room may have been deleted while the file was downloading.
          const target = await Room.find(roomId)
          if (!target) {
            await file.discard()
            throw new Error('room_not_found')
          }
          const filename = await file.place(episodeFilename(target, file.ext))
          try {
            const episode = await addEpisode(target, title, filename)
            return {
              redirectTo: `/room/${target.slug}`,
              roomId: target.id,
              roomHasPassword: target.hasPassword,
              episodeId: episode.id,
            }
          } catch (error) {
            await removeVideoFile(filename)
            throw error
          }
        },
      })
      if (wanted) adding.set(roomId, [...(adding.get(roomId) ?? []), { jobId, key: wanted }])
      return ctx.response.json({ success: true, data: { jobId } })
    } catch (error) {
      return fail(ctx, 422, error instanceof Error ? error.message : 'That link could not be used.')
    }
  }

  /** PATCH /api/rooms/:slug/episodes/:id { title?, position? } */
  async update(ctx: Ctx) {
    const found = await this.loadManaged(ctx, 'edit')
    if (!found) return
    const { room } = found
    const episode = await this.episodeOf(room, ctx.params.id)
    if (!episode) return fail(ctx, 404, 'episode_not_found')
    const body = ctx.request.body()

    if ('title' in body) {
      const title = cleanTitle(body.title)
      if (!title) return fail(ctx, 422, 'title_required')
      episode.title = title
      await episode.save()
    }

    if ('position' in body) {
      const wanted = Number(body.position)
      if (!Number.isInteger(wanted)) return fail(ctx, 422, 'invalid_position')
      await withRoomLock(room.id, async () => {
        await db.transaction(async (trx) => {
          const rows = await RoomEpisode.query({ client: trx })
            .where('room_id', room.id)
            .orderBy('position', 'asc')
            .orderBy('id', 'asc')
          const others = rows.filter((r) => r.id !== episode.id)
          const index = Math.min(Math.max(wanted, 1), rows.length) - 1
          others.splice(index, 0, episode)
          for (const [i, row] of others.entries()) {
            if (row.position !== i + 1 || row.id === episode.id) {
              await RoomEpisode.query({ client: trx }).where('id', row.id).update({ position: i + 1 })
            }
          }
        })
      })
    }

    await room.refresh()
    episodesChanged(room.slug)
    return ctx.response.json({ success: true, data: await this.list(room) })
  }

  /** DELETE /api/rooms/:slug/episodes/:id — the row and its files; never the current one. */
  async destroy(ctx: Ctx) {
    const found = await this.loadManaged(ctx, 'edit')
    if (!found) return
    const { room } = found
    const result = await withRoomLock(room.id, async () => {
      await room.refresh()
      const episode = await this.episodeOf(room, ctx.params.id)
      if (!episode) return 'episode_not_found'
      if (episode.id === room.currentEpisodeId) return 'episode_is_current'
      await deleteEpisode(room, episode)
      return null
    })
    if (result === 'episode_not_found') return fail(ctx, 404, result)
    if (result === 'episode_is_current') return fail(ctx, 409, result)
    episodesChanged(room.slug)
    return ctx.response.json({ success: true, data: await this.list(room) })
  }

  /**
   * POST /api/rooms/:slug/episodes/:id/play — the room switches to this
   * episode for everyone (paused at where the group stopped in it).
   */
  async play(ctx: Ctx) {
    const found = await this.load(ctx)
    if (!found) return
    const { user, room } = found
    if (!(await canDo(user, room, 'control'))) {
      return fail(ctx, 403, 'host_only')
    }

    const result = await withRoomLock(room.id, async () => {
      await room.refresh()
      const episode = await this.episodeOf(room, ctx.params.id)
      if (!episode) return null
      if (episode.id === room.currentEpisodeId) return { episode, switched: false }
      await switchToEpisode(room, episode)
      return { episode, switched: true }
    })
    if (!result) return fail(ctx, 404, 'episode_not_found')
    // Already playing it: nothing to do (don't yank everyone back).
    if (!result.switched) return ctx.response.json({ success: true, data: await this.list(room) })

    announceSwitch(room, result.episode)
    episodesChanged(room.slug)
    return ctx.response.json({ success: true, data: await this.list(room) })
  }

  /**
   * DELETE /api/rooms/:slug/video[?episodeId=] — deletes the room's video but
   * keeps the room (host only).
   *
   * - Series room: deletes the chosen episode (default: the current one). The
   *   current one first switches the room to the next episode (or the one
   *   before); the last one left makes the room empty.
   * - Other rooms: frees the file / torrent / link and the room becomes
   *   `empty` — the host can add a new video, viewers reload.
   */
  async destroyVideo(ctx: Ctx) {
    const found = await this.loadManaged(ctx, 'edit')
    if (!found) return
    const { room } = found
    const wanted = ctx.request.input('episodeId')
    const result = await withRoomLock(room.id, async () => {
      await room.refresh()
      if (room.roomType === 'empty' || room.roomType === 'tv') return { error: 'room_has_no_video' as const }
      const episodes = await RoomEpisode.query().where('room_id', room.id).orderBy('position', 'asc').orderBy('id', 'asc')

      if (episodes.length) {
        const target = wanted ? episodes.find((e) => e.id === Number(wanted)) : episodes.find((e) => e.id === room.currentEpisodeId)
        if (!target) return { error: 'episode_not_found' as const }
        const others = episodes.filter((e) => e.id !== target.id)
        if (target.id !== room.currentEpisodeId) {
          await deleteEpisode(room, target)
          return { kind: 'episode' as const }
        }
        if (others.length) {
          // Switch first, so nobody plays a file that is about to go.
          const next = others.find((e) => e.position > target.position) ?? others[others.length - 1]
          await switchToEpisode(room, next, false)
          await deleteEpisode(room, target)
          return { kind: 'switched' as const, next }
        }
        // The last episode: the room becomes empty.
        await target.delete()
        await clearEpisodeEvents(room.id, target.id)
        if (target.subtitleFilename && target.subtitleFilename !== room.subtitleFilename) {
          await unlinkSubtitleIfUnused(target.subtitleFilename, room.id)
        }
        room.currentEpisodeId = null
      }

      await releaseRoomSource(room)
      if (room.subtitleFilename) await unlinkSubtitleIfUnused(room.subtitleFilename, room.id)
      await removeHls(room.slug).catch(() => {})
      room.merge({
        roomType: 'empty',
        videoFilename: '',
        torrentDir: null,
        magnet: null,
        externalUrl: null,
        subtitleFilename: null,
        subtitleOffset: 0,
        lastPosition: null,
        currentEpisodeId: null,
        streamKind: null,
        streamSource: null,
        streamRef: null,
        streamHeaders: null,
        streamRelay: false,
      })
      await room.save()
      return { kind: 'emptied' as const }
    })

    if ('error' in result) return fail(ctx, result.error === 'episode_not_found' ? 404 : 409, result.error!)
    if (result.kind === 'switched') announceSwitch(room, result.next)
    if (result.kind === 'emptied') roomVideoReady(room.slug, 'empty')
    else episodesChanged(room.slug)
    return ctx.response.json({ success: true, data: { roomType: room.roomType, ...(await this.list(room)) } })
  }
}
