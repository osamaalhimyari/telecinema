import { unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import app from '@adonisjs/core/services/app'
import type Room from '#models/room'
import { dropRoom } from '#start/socket'
import { removeRoomTorrent } from '#services/torrent_streamer'
import { dropYoutubeStream } from '#services/youtube_stream'
import { removeHls } from '#services/hls_transcoder'

/**
 * Deletes a room with everything it owns on disk and in memory. The single
 * implementation used by the app API, the website and the admin panel, so the
 * three can never drift. Permission / password / "still watched" checks stay
 * with the callers.
 */
export async function removeRoom(room: Room): Promise<void> {
  if (room.roomType === 'youtube') {
    // Only an in-memory resolved-URL cache — no files on disk.
    dropYoutubeStream(room.slug)
  } else if (room.roomType === 'torrent') {
    // Tear down the swarm and delete its cached pieces under storage/torrents.
    await removeRoomTorrent(room)
  } else if (room.videoFilename) {
    await unlink(app.makePath('storage/videos', basename(room.videoFilename))).catch(() => {})
  }
  if (room.subtitleFilename) {
    await unlink(app.makePath('storage/subtitles', basename(room.subtitleFilename))).catch(() => {})
  }
  await removeHls(room.slug).catch(() => {})
  dropRoom(room.slug)
  await room.delete()
}
