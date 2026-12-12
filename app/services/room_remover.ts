import { randomUUID } from 'node:crypto'
import { rename, unlink } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import Room from '#models/room'
import RoomEpisode from '#models/room_episode'
import { clearRoomEvents } from '#services/room_events'
import { forgetVideoSize } from '#services/video_size'
import { dropRoom } from '#start/socket'
import { removeRoomTorrent } from '#services/torrent_streamer'
import { dropYoutubeStream } from '#services/youtube_stream'
import { removeHls } from '#services/hls_transcoder'

/**
 * Deletes a room with everything it owns on disk and in memory. The single
 * implementation used by the app API, the website and the admin panel, so the
 * three can never drift. Permission / password / "still watched" checks stay
 * with the callers.
 *
 * Copied rooms (share links) point at the same video / subtitle file and the
 * same torrent as their original, so a file or swarm is only removed when no
 * other room still uses it.
 */
export async function removeRoom(room: Room): Promise<void> {
  await releaseRoomSource(room)
  if (room.subtitleFilename) {
    await unlinkSubtitleIfUnused(room.subtitleFilename, room.id)
  }
  // Series rooms: every other episode's video and subtitle file, then the rows.
  const episodes = await RoomEpisode.query().where('room_id', room.id)
  for (const ep of episodes) {
    if (ep.videoFilename && ep.videoFilename !== room.videoFilename) {
      await releaseVideo(ep.videoFilename, room)
    }
    if (ep.subtitleFilename && ep.subtitleFilename !== room.subtitleFilename) {
      await unlinkSubtitleIfUnused(ep.subtitleFilename, room.id)
    }
  }
  await RoomEpisode.query().where('room_id', room.id).delete()
  await clearRoomEvents(room.id)
  await removeHls(room.slug).catch(() => {})
  dropRoom(room.slug)
  await room.delete()
}

/**
 * Frees the room's own video source (file, torrent swarm or YouTube cache),
 * unless a copy of the room still uses it. Used when deleting a room and when
 * its video is replaced (POST /api/rooms/:slug/source with `replace`).
 * `replacing`: the room stays, so a file one of its own episodes still plays
 * (a series room's current episode) is kept.
 */
export async function releaseRoomSource(room: Room, { replacing = false } = {}): Promise<void> {
  if (room.roomType === 'youtube') {
    // Only an in-memory resolved-URL cache — no files on disk.
    dropYoutubeStream(room.slug)
  } else if (room.roomType === 'torrent') {
    // Tear down the swarm and delete its cached pieces under storage/torrents,
    // unless a copy of this room still streams the same torrent.
    if (!(await torrentStillUsed(room))) await removeRoomTorrent(room)
  } else if (room.videoFilename) {
    const ownEpisode =
      replacing &&
      (await db.from('room_episodes').where('room_id', room.id).where('video_filename', room.videoFilename).first())
    if (!ownEpisode) await releaseVideo(room.videoFilename, room)
  }
}

/**
 * Whether a room other than [exceptId] — or an episode of another room —
 * references this column value.
 */
async function usedByOtherRoom(column: string, value: string, exceptId: number | null): Promise<boolean> {
  const q = Room.query().where(column, value)
  if (exceptId !== null) q.whereNot('id', exceptId)
  if (await q.first()) return true
  if (column !== 'video_filename' && column !== 'subtitle_filename') return false
  const e = db.from('room_episodes').where(column, value)
  if (exceptId !== null) e.whereNot('room_id', exceptId)
  return !!(await e.first())
}

/**
 * Deletes one episode's files (the row itself is the caller's), keeping any
 * file another room or episode still uses.
 */
export async function removeEpisodeFiles(ep: RoomEpisode, room: Room): Promise<void> {
  const inUse = async (column: string, value: string) => {
    if (await Room.query().where(column, value).first()) return true
    return !!(await db.from('room_episodes').where(column, value).whereNot('id', ep.id).first())
  }
  if (ep.videoFilename) {
    if (!(await inUse('video_filename', ep.videoFilename))) {
      await unlink(app.makePath('storage/videos', basename(ep.videoFilename))).catch(() => {})
      forgetVideoSize(ep.videoFilename)
    } else {
      // Kept for a copy: move a `<slug>.<ext>` name out of this room's way.
      await renameSlugFile(ep.videoFilename, room, null)
    }
  }
  if (ep.subtitleFilename && !(await inUse('subtitle_filename', ep.subtitleFilename))) {
    await unlink(app.makePath('storage/subtitles', basename(ep.subtitleFilename))).catch(() => {})
  }
}

async function torrentStillUsed(room: Room): Promise<boolean> {
  if (room.magnet && (await usedByOtherRoom('magnet', room.magnet, room.id))) return true
  if (room.torrentDir && (await usedByOtherRoom('torrent_dir', room.torrentDir, room.id))) return true
  return false
}

/**
 * Deletes one of the room's video files (its current video or an episode's),
 * or — when a copy still plays it — keeps it. A kept file named after this
 * room's slug (`<slug>.<ext>`) is renamed and the copies re-pointed, because
 * the slug becomes free and a new room with the same name would otherwise
 * overwrite the file the copies play.
 */
async function releaseVideo(filename: string, room: Room): Promise<void> {
  if (!(await usedByOtherRoom('video_filename', filename, room.id))) {
    await unlink(app.makePath('storage/videos', basename(filename))).catch(() => {})
    forgetVideoSize(filename)
    return
  }
  await renameSlugFile(filename, room, room.id)
}

/**
 * Renames a kept video named `<room slug>.<ext>` to a fresh `shared-…` name and
 * re-points every room and episode row that uses it (except [exceptRoomId]'s).
 */
async function renameSlugFile(filename: string, room: Room, exceptRoomId: number | null): Promise<void> {
  const name = basename(filename)
  const ext = extname(name)
  if (name.slice(0, name.length - ext.length) !== room.slug) return
  const fresh = `shared-${randomUUID().slice(0, 12)}${ext}`
  try {
    await rename(app.makePath('storage/videos', name), app.makePath('storage/videos', fresh))
  } catch {
    return // in use / gone — keep the old name
  }
  forgetVideoSize(filename)
  const rooms = Room.query().where('video_filename', filename)
  if (exceptRoomId !== null) rooms.whereNot('id', exceptRoomId)
  await rooms.update({ video_filename: fresh })
  const episodes = db.from('room_episodes').where('video_filename', filename)
  if (exceptRoomId !== null) episodes.whereNot('room_id', exceptRoomId)
  await episodes.update({ video_filename: fresh })
}

/**
 * Deletes a subtitle file from storage/subtitles unless another room (other
 * than [exceptRoomId]) still uses it. Used when a room is deleted and when a
 * room's subtitle is replaced.
 */
export async function unlinkSubtitleIfUnused(filename: string, exceptRoomId: number | null): Promise<void> {
  if (await usedByOtherRoom('subtitle_filename', filename, exceptRoomId)) return
  await unlink(app.makePath('storage/subtitles', basename(filename))).catch(() => {})
}
