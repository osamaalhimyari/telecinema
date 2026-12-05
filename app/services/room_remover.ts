import { randomUUID } from 'node:crypto'
import { rename, unlink } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import app from '@adonisjs/core/services/app'
import Room from '#models/room'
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
  if (room.roomType === 'youtube') {
    // Only an in-memory resolved-URL cache — no files on disk.
    dropYoutubeStream(room.slug)
  } else if (room.roomType === 'torrent') {
    // Tear down the swarm and delete its cached pieces under storage/torrents,
    // unless a copy of this room still streams the same torrent.
    if (!(await torrentStillUsed(room))) await removeRoomTorrent(room)
  } else if (room.videoFilename) {
    await releaseVideo(room)
  }
  if (room.subtitleFilename) {
    await unlinkSubtitleIfUnused(room.subtitleFilename, room.id)
  }
  await removeHls(room.slug).catch(() => {})
  dropRoom(room.slug)
  await room.delete()
}

/** Whether a room other than [exceptId] references this column value. */
async function usedByOtherRoom(column: string, value: string, exceptId: number | null): Promise<boolean> {
  const q = Room.query().where(column, value)
  if (exceptId !== null) q.whereNot('id', exceptId)
  return !!(await q.first())
}

async function torrentStillUsed(room: Room): Promise<boolean> {
  if (room.magnet && (await usedByOtherRoom('magnet', room.magnet, room.id))) return true
  if (room.torrentDir && (await usedByOtherRoom('torrent_dir', room.torrentDir, room.id))) return true
  return false
}

/**
 * Deletes the room's video file, or — when a copy still plays it — keeps it.
 * A kept file named after this room's slug (`<slug>.<ext>`) is renamed and the
 * copies re-pointed, because the slug becomes free and a new room with the
 * same name would otherwise overwrite the file the copies play.
 */
async function releaseVideo(room: Room): Promise<void> {
  const name = basename(room.videoFilename)
  if (!(await usedByOtherRoom('video_filename', room.videoFilename, room.id))) {
    await unlink(app.makePath('storage/videos', name)).catch(() => {})
    return
  }
  const ext = extname(name)
  if (name.slice(0, name.length - ext.length) !== room.slug) return
  const fresh = `shared-${randomUUID().slice(0, 12)}${ext}`
  try {
    await rename(app.makePath('storage/videos', name), app.makePath('storage/videos', fresh))
  } catch {
    return // in use / gone — keep the old name
  }
  await Room.query()
    .where('video_filename', room.videoFilename)
    .whereNot('id', room.id)
    .update({ video_filename: fresh })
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
