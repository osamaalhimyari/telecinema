import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { videoFileSize } from '#services/video_size'
import { randomUUID } from 'node:crypto'
import Room from '#models/room'
import User from '#models/user'
import Group from '#models/group'
import { createRoomValidator } from '#validators/room'
import { moveRoomValidator } from '#validators/group'
import { getViewerCount, io, broadcastVoiceMessage, setRoomGroup, roomMoved, roomVideoReady } from '#start/socket'
import { canManageRoom, findRoomForUser, isMember, userGroupIds, apiUser } from '#services/access'
import { canDeleteRoom, canDo } from '#services/room_permissions'
import { releaseRoomSource, removeRoom, unlinkSubtitleIfUnused } from '#services/room_remover'
import { videoSizeLimit, videoExtensions, subtitleSizeLimit, voiceSizeLimit } from '#services/upload_limits'
import { directVideoUrl } from '#services/drive_link'
import { resolveTelegramPost, isTelegramUrl, TelegramError } from '#services/telegram_resolver'
import { getSetting } from '#services/app_settings'
import {
  startUrlDownload,
  getJob,
  listDownloadJobs,
  cancelDownloadJob,
} from '#services/video_downloader'
import {
  startTorrentRoom,
  startMagnetDownload,
  getTorrentJob,
  listTorrentJobs,
  cancelTorrentJob,
} from '#services/torrent_streamer'
import {
  startYoutubeDownload,
  getYoutubeJob,
  listYoutubeJobs,
  cancelYoutubeJob,
  isYoutubeUrl,
} from '#services/youtube_downloader'
import { resolveYoutubeStream } from '#services/youtube_stream'
import { refreshStream, saveScriptSubtitle, streamFieldsFor } from '#services/stream_rooms'
import { SourceError } from '#services/sources/errors'
import app from '@adonisjs/core/services/app'
import hash from '@adonisjs/core/services/hash'
import type { HttpContext } from '@adonisjs/core/http'

/** Accepted extensions for subtitle uploads. */
const SUBTITLE_EXTENSIONS = ['srt', 'vtt']

/** Accepted extensions for chat voice clips (the app records AAC-LC `.m4a`; the
 *  rest cover other recorder backends). */
const VOICE_EXTENSIONS = ['m4a', 'aac', 'mp4', 'mp3', 'ogg', 'oga', 'opus', 'webm', 'wav', '3gp', 'caf']

/**
 * Re-encodes a subtitle file's bytes to UTF-8 so non-Latin text (notably
 * Arabic) renders correctly on every client instead of showing as garbled
 * symbols. Many `.srt` files in the wild — Arabic ones especially — are saved
 * in the legacy Windows-1256 codepage; both render paths (libmpv tracks and the
 * embed overlay) expect UTF-8.
 *
 * Strategy: keep the bytes if they already decode as valid UTF-8 (the common
 * case, including plain ASCII); otherwise decode them as Windows-1256 and
 * return UTF-8. Node ships full-ICU, so the `windows-1256` decoder is built in
 * — no extra dependency. A leading UTF-8 BOM, if present, is stripped.
 */
function normalizeSubtitleToUtf8(input: Buffer): Buffer {
  let buf = input
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    buf = buf.subarray(3)
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return Buffer.from(text, 'utf-8')
  } catch {
    try {
      const text = new TextDecoder('windows-1256').decode(buf)
      return Buffer.from(text, 'utf-8')
    } catch {
      /* Unknown decoder on this build — leave the bytes untouched. */
      return buf
    }
  }
}


/**
 * URL-safe slug from a free-text room name — a twin of the helper in
 * RoomsController so the JSON API derives slugs identically.
 */
function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/**
 * JSON API for the watch-party rooms, consumed by the Flutter client.
 *
 * It is a thin, **stateless** mirror of the server-rendered RoomsController:
 * the web app gates a protected room through a session flag, but a mobile
 * client has no session — so `unlock` here only *verifies* the password and
 * the app remembers the success locally. The realtime sync, chat, presence
 * and voice all run over the same Socket.io protocol the web client uses; this
 * controller only owns the room catalogue and lifecycle over HTTP.
 *
 * Every response follows the `{ success, message?, data? }` envelope the
 * Flutter `ApiResponse`/`DioApiClient` expects.
 */
const roomNotFound = (response: HttpContext['response']) =>
  response.status(404).json({ success: false, message: 'room_not_found' })

export default class RoomsApiController {
  /** The signed-in caller, or null in legacy open mode (sign-in not enforced). */
  private user(ctx: HttpContext): User | null {
    return apiUser(ctx)
  }

  /** Serializes a room into the JSON the app consumes (filenames + computed). */
  private async serialize(room: Room) {
    return {
      ...room.serialize(),
      viewerCount: getViewerCount(room.slug),
      videoSize: await videoFileSize(room.videoFilename),
    }
  }

  /**
   * GET /api/rooms[?groupId=] — rooms of the caller's groups, newest first.
   * Legacy open mode (no user, sign-in not enforced): every room.
   */
  async index(ctx: HttpContext) {
    const { request, response } = ctx
    const user = this.user(ctx)
    const query = Room.query().orderBy('id', 'desc')
    if (user) {
      const groups = [...(await userGroupIds(user.id))]
      const wanted = Number(request.input('groupId'))
      if (Number.isInteger(wanted) && wanted > 0) {
        query.where('group_id', groups.includes(wanted) ? wanted : -1)
      } else {
        query.whereIn('group_id', groups.length ? groups : [-1])
      }
    }
    const rooms = await query
    return response.json({
      success: true,
      data: { rooms: await Promise.all(rooms.map((r) => this.serialize(r))) },
    })
  }

  /** GET /api/rooms/:slug — a single room, or 404. */
  async show(ctx: HttpContext) {
    const room = await findRoomForUser(ctx.params.slug, this.user(ctx))
    if (!room) return roomNotFound(ctx.response)
    return ctx.response.json({ success: true, data: { room: await this.serialize(room) } })
  }

  /**
   * PATCH /api/rooms/:slug { groupId } — move the room to another group. The
   * caller must manage the room (creator or group owner) and be a member of
   * the target group. Viewers who are not members of the target are removed.
   */
  async update(ctx: HttpContext) {
    const user = this.user(ctx)
    if (!user) return ctx.response.status(401).json({ success: false, message: 'unauthenticated' })
    const room = await findRoomForUser(ctx.params.slug, user)
    if (!room) return roomNotFound(ctx.response)
    const { groupId } = await ctx.request.validateUsing(moveRoomValidator)
    if (!(await canManageRoom(user, room))) {
      return ctx.response.status(403).json({ success: false, message: 'not_room_manager' })
    }
    if (!(await isMember(user.id, groupId))) {
      return ctx.response.status(404).json({ success: false, message: 'group_not_found' })
    }
    const from = room.groupId
    if (from !== groupId) {
      room.groupId = groupId
      await room.save()
      await roomMoved(room.slug, from, groupId)
    }
    return ctx.response.json({ success: true, data: { room: await this.serialize(room) } })
  }

  /**
   * POST /api/rooms/:slug/unlock — verify a room password. Stateless: returns
   * `{ success: true }` when the password matches so the client can proceed;
   * 403 otherwise. Open rooms always succeed.
   */
  async unlock(ctx: HttpContext) {
    const { request, response } = ctx
    const room = await findRoomForUser(ctx.params.slug, this.user(ctx))
    if (!room) return roomNotFound(response)
    if (!room.hasPassword) {
      return response.json({ success: true })
    }

    const password = String(request.input('password') ?? '')
    if (room.passwordHash && (await hash.verify(room.passwordHash, password))) {
      return response.json({ success: true })
    }
    return response.status(403).json({ success: false, message: 'incorrect_password' })
  }

  /**
   * POST /api/rooms — create a room. Mirrors the three web flows:
   *   - `download` → starts a background fetch; returns a `jobId` to poll.
   *   - `torrent`  → starts a background swarm add; returns a `jobId` to poll.
   *   - `upload`   → multipart video file; returns the created room.
   */
  async store(ctx: HttpContext) {
    const { request, response } = ctx
    const {
      groupId: requestedGroupId,
      name,
      password,
      roomType,
      videoUrl: rawVideoUrl,
      magnet,
      reactions,
      category,
      imdbId,
      maxHeight,
      thumbnail,
      streamSource,
      streamRef,
      videoMode,
    } = await request.validateUsing(createRoomValidator)
    // A Google Drive share link becomes the direct file link.
    const videoUrl = directVideoUrl(rawVideoUrl)

    // Stable per-install id sent by the mobile client, so a long-running
    // download/torrent it kicks off can be listed and cancelled later — even
    // after a socket reconnect changes its realtime token.
    const deviceId = request.header('x-device-id') ?? null

    const fail = (message: string, status = 422) =>
      response.status(status).json({ success: false, message })

    // Every room lives in a group the creator belongs to. Legacy open mode
    // (no user) puts it in the Legacy group, as before accounts existed.
    const user = this.user(ctx)
    let groupId: number | null
    if (user) {
      if (!requestedGroupId) return fail('group_required')
      if (!(await isMember(user.id, requestedGroupId))) return fail('group_not_found', 404)
      groupId = requestedGroupId
    } else {
      groupId = (await Group.query().where('is_legacy', true).first())?.id ?? null
    }
    const owner = { groupId, createdBy: user?.id ?? null }
    const MAX_VIDEO_SIZE = await videoSizeLimit()
    const VIDEO_EXTENSIONS = await videoExtensions()

    // ---- stream (a direct link on another site, never downloaded) ---------
    if (roomType === 'stream') {
      if (!(await getSetting<boolean>('stream', 'enabled'))) return fail('stream_disabled')
      let pick
      try {
        pick = await streamFieldsFor({ videoUrl, streamSource, streamRef })
      } catch (error) {
        return fail(error instanceof SourceError ? error.key : 'stream_bad_link')
      }
      const fields = pick.fields
      const slug = await this.uniqueSlug(name)
      const room = await Room.create({
        name,
        slug,
        videoFilename: '',
        thumbnailFilename: thumbnail ?? '',
        roomType: 'stream',
        isUserCreated: true,
        ...owner,
        ...fields,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: imdbId ?? null,
      })
      await saveScriptSubtitle(room, pick.subtitle)
      setRoomGroup(room.slug, room.groupId)
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    // ---- empty room (the video is added later) ---------------------------
    // Made from a title page before any link is chosen. The host adds the
    // first video with POST /api/rooms/:slug/source; the room then becomes
    // that video's type. `videoMode: stream` keeps it a stream room for good.
    if (roomType === 'empty') {
      if (videoMode === 'stream' && !(await getSetting<boolean>('stream', 'enabled'))) return fail('stream_disabled')
      const slug = await this.uniqueSlug(name)
      const room = await Room.create({
        name,
        slug,
        videoFilename: '',
        externalUrl: null,
        thumbnailFilename: thumbnail ?? '',
        roomType: 'empty',
        videoMode: videoMode ?? null,
        isUserCreated: true,
        ...owner,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: imdbId ?? null,
      })
      setRoomGroup(room.slug, room.groupId)
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    // ---- youtube stream (no download) ----------------------------------
    // A pasted YouTube link is played by streaming: the watch URL is stored and
    // resolved on demand to a direct googlevideo stream, proxied over
    // `/youtube/:slug`. Created synchronously (nothing to download), but we
    // resolve once up front to validate the link and warm the cache; a link
    // that can't be resolved never leaves a dead room behind.
    if (roomType === 'youtube') {
      if (!(await getSetting<boolean>('youtube', 'enabled'))) return fail('youtube_disabled')
      if (!videoUrl || !isYoutubeUrl(videoUrl)) return fail('Please paste a YouTube link.')
      const slug = await this.uniqueSlug(name)
      const room = await Room.create({
        name,
        slug,
        videoFilename: '',
        externalUrl: videoUrl,
        thumbnailFilename: thumbnail ?? '',
        roomType: 'youtube',
        isUserCreated: true,
        ...owner,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: imdbId ?? null,
      })
      try {
        await resolveYoutubeStream(slug, videoUrl)
      } catch {
        await room.delete()
        return fail('That YouTube link could not be used.')
      }
      setRoomGroup(room.slug, room.groupId)
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    // ---- live TV (on-device playback) ----------------------------------
    // The packed stream (origin URL + per-channel headers + tree path) rides in
    // `videoUrl` and is stored verbatim as the room's externalUrl. Clients
    // unpack it and play the origin on-device with its headers, re-resolving a
    // fresh token via the tree path when it expires — so the server only stores
    // it (no download, no relay). Created synchronously.
    if (roomType === 'tv') {
      if (!videoUrl) return fail('Please choose a channel.')
      const slug = await this.uniqueSlug(name)
      const room = await Room.create({
        name,
        slug,
        videoFilename: '',
        externalUrl: videoUrl,
        thumbnailFilename: thumbnail ?? '',
        roomType: 'tv',
        isUserCreated: true,
        ...owner,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: imdbId ?? null,
      })
      setRoomGroup(room.slug, room.groupId)
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    // ---- play locally (video stays on each viewer's device) ------------
    // A `local` room needs no server file: every viewer supplies their own copy
    // (any file they like — nothing is matched by name or size) and only
    // playback controls are synced; per-viewer offset absorbs slight differences.
    // The creator MAY still upload the file (multipart `video`) so viewers
    // without it can stream online. Either way the row is created synchronously.
    if (roomType === 'local') {
      const slug = await this.uniqueSlug(name)
      let videoFilename = ''
      const localVideo = request.file('video', {
        size: MAX_VIDEO_SIZE,
        extnames: VIDEO_EXTENSIONS,
      })
      if (localVideo) {
        if (!localVideo.isValid) {
          return fail(localVideo.errors[0]?.message ?? 'The uploaded file is not a supported video.')
        }
        videoFilename = `${slug}.${(localVideo.extname || 'mp4').toLowerCase()}`
        try {
          await localVideo.move(app.makePath('storage/videos'), {
            name: videoFilename,
            overwrite: true,
          })
        } catch {
          return fail('The video could not be saved. Please try again.', 500)
        }
      }
      const room = await Room.create({
        name,
        slug,
        videoFilename,
        externalUrl: null,
        thumbnailFilename: thumbnail ?? '',
        roomType: 'local',
        isUserCreated: true,
        ...owner,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: imdbId ?? null,
      })
      setRoomGroup(room.slug, room.groupId)
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    // ---- download from a link OR a magnet ------------------------------
    // The server fetches the video to disk either way; a magnet is downloaded
    // fully (then served as a normal file room) instead of streamed on demand.
    if (roomType === 'download') {
      if (magnet) {
        try {
          const jobId = startMagnetDownload({
            name,
            password: password ?? null,
            magnet,
            reactions: reactions ?? null,
            category: category ?? null,
            imdbId: imdbId ?? null,
            thumbnail: thumbnail ?? null,
            deviceId,
            ...owner,
          })
          return response.json({ success: true, data: { jobId } })
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'torrent_invalid_magnet')
        }
      }
      if (!videoUrl) return fail('Please paste a link or a magnet.')
      // A public Telegram post: resolve its direct video URL first, then it
      // downloads like any other link.
      let downloadUrl = videoUrl
      if (isTelegramUrl(videoUrl)) {
        if (!(await getSetting<boolean>('telegram', 'enabled'))) return fail('telegram_disabled')
        try {
          downloadUrl = await resolveTelegramPost(videoUrl)
        } catch (error) {
          return fail(error instanceof TelegramError ? error.message : 'telegram_resolve_failed')
        }
      }
      // A YouTube link is not a plain file the URL downloader can stream, so it
      // is handed to yt-dlp (which fetches it into a normal `download` room).
      if (isYoutubeUrl(videoUrl)) {
        if (!(await getSetting<boolean>('youtube', 'enabled'))) return fail('youtube_disabled')
        try {
          const jobId = startYoutubeDownload({
            name,
            password: password ?? null,
            url: videoUrl,
            reactions: reactions ?? null,
            category: category ?? null,
            imdbId: imdbId ?? null,
            maxHeight: maxHeight ?? null,
            thumbnail: thumbnail ?? null,
            deviceId,
            ...owner,
          })
          return response.json({ success: true, data: { jobId } })
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'That YouTube link could not be used.')
        }
      }
      try {
        const jobId = startUrlDownload({
          name,
          password: password ?? null,
          url: downloadUrl,
          reactions: reactions ?? null,
          category: category ?? null,
          imdbId: imdbId ?? null,
          thumbnail: thumbnail ?? null,
          deviceId,
          ...owner,
        })
        return response.json({ success: true, data: { jobId } })
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'That link could not be used.')
      }
    }

    // ---- magnet / torrent stream ---------------------------------------
    if (roomType === 'torrent') {
      if (!magnet) return fail('Please paste a magnet link.')
      try {
        const jobId = startTorrentRoom({
          name,
          password: password ?? null,
          magnet,
          reactions: reactions ?? null,
          category: category ?? null,
          imdbId: imdbId ?? null,
          thumbnail: thumbnail ?? null,
          deviceId,
          ...owner,
        })
        return response.json({ success: true, data: { jobId } })
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'torrent_invalid_magnet')
      }
    }

    // ---- direct upload --------------------------------------------------
    const video = request.file('video', { size: MAX_VIDEO_SIZE, extnames: VIDEO_EXTENSIONS })
    if (!video) return fail('Please choose a video file to upload.')
    if (!video.isValid) {
      return fail(video.errors[0]?.message ?? 'The uploaded file is not a supported video.')
    }

    const slug = await this.uniqueSlug(name)
    const videoFilename = `${slug}.${(video.extname || 'mp4').toLowerCase()}`
    try {
      await video.move(app.makePath('storage/videos'), { name: videoFilename, overwrite: true })
    } catch {
      return fail('The video could not be saved. Please try again.', 500)
    }

    const room = await Room.create({
      name,
      slug,
      videoFilename,
      // A real poster if one was passed; otherwise the model's beforeCreate hook
      // assigns a random placeholder.
      thumbnailFilename: thumbnail ?? '',
      roomType: 'upload',
      isUserCreated: true,
      ...owner,
      passwordHash: password ? await hash.make(password) : null,
      reactions: reactions ?? null,
      category: category ?? null,
      imdbId: imdbId ?? null,
    })
    setRoomGroup(room.slug, room.groupId)
    return response.json({ success: true, data: { room: await this.serialize(room) } })
  }

  /**
   * GET /api/rooms/download/:jobId — progress of a link-based room creation.
   * Once `status` is `done`, `slug` points at the finished room.
   */
  async downloadProgress({ params, response }: HttpContext) {
    const jobId = String(params.jobId)

    /**
     * A torrent room shares this poll: it reaches `done` (with its slug) once
     * the swarm metadata is in and the room row exists — playback streams from
     * there, so there is no download bar to wait on.
     */
    const torrentJob = getTorrentJob(jobId)
    if (torrentJob) {
      return response.json({
        success: true,
        data: {
          status: torrentJob.status,
          percent: torrentJob.percent,
          bytesDownloaded: torrentJob.bytesDownloaded,
          totalBytes: torrentJob.totalBytes,
          error: torrentJob.error,
          slug: torrentJob.slug,
        },
      })
    }

    /** A YouTube room shares this poll too: it reaches `done` (with its slug)
     * once yt-dlp finishes and the room row exists. */
    const ytJob = getYoutubeJob(jobId)
    if (ytJob) {
      return response.json({
        success: true,
        data: {
          status: ytJob.status,
          percent: ytJob.percent,
          bytesDownloaded: ytJob.bytesDownloaded,
          totalBytes: ytJob.totalBytes,
          error: ytJob.error,
          slug: ytJob.slug,
        },
      })
    }

    const job = getJob(jobId)
    if (!job) {
      return response
        .status(404)
        .json({ success: false, message: 'That download is no longer available.' })
    }
    const slug =
      job.status === 'done' && job.redirectTo ? job.redirectTo.replace('/room/', '') : null
    return response.json({
      success: true,
      data: {
        status: job.status,
        percent: job.percent,
        bytesDownloaded: job.bytesDownloaded,
        totalBytes: job.totalBytes,
        error: job.error,
        slug,
        // Episode downloads (POST /api/rooms/:slug/episodes): the new episode.
        ...(job.episodeId ? { episodeId: job.episodeId } : {}),
      },
    })
  }

  /**
   * GET /api/operations — every in-flight (and recently finished) server
   * transfer this device started: URL downloads, magnet downloads, and torrent
   * room creations. Identified by the `x-device-id` header (or `?deviceId=`),
   * so the mobile client can show + cancel its operations even after a socket
   * reconnect. Newest first.
   */
  async operations({ request, response }: HttpContext) {
    const deviceId = request.header('x-device-id') ?? (String(request.input('deviceId') ?? '') || null)

    const all = [
      ...listDownloadJobs(deviceId),
      ...listTorrentJobs(deviceId),
      ...listYoutubeJobs(deviceId),
    ].sort((a, b) => b.createdAt - a.createdAt)
    return response.json({ success: true, data: { operations: all } })
  }

  /**
   * POST /api/rooms/download/:jobId/cancel — cancel a running transfer the
   * device owns. Dispatches to whichever service holds the job; a job already
   * finished or owned by another device returns 404.
   */
  async cancelOperation({ params, request, response }: HttpContext) {
    const jobId = String(params.jobId)
    const deviceId = request.header('x-device-id') ?? (String(request.input('deviceId') ?? '') || null)

    const canceled =
      cancelDownloadJob(jobId, deviceId) ||
      cancelTorrentJob(jobId, deviceId) ||
      cancelYoutubeJob(jobId, deviceId)
    if (!canceled) {
      return response
        .status(404)
        .json({ success: false, message: 'That operation is no longer available.' })
    }
    return response.json({ success: true })
  }

  /**
   * DELETE /api/rooms/:slug — delete a room and its files. Protected rooms
   * require the password in the body, and a room can only be torn down once
   * nobody else is watching (the requester counts as one viewer).
   */
  async destroy(ctx: HttpContext) {
    const { request, response } = ctx
    const user = this.user(ctx)
    const room = await findRoomForUser(ctx.params.slug, user)
    if (!room) return roomNotFound(response)

    // The room's creator, its group owner, or a member allowed to delete it.
    if (!(await canDeleteRoom(user, room))) {
      return response.status(403).json({ success: false, message: 'no_permission' })
    }

    if (room.passwordHash) {
      const password = String(request.input('password') ?? '')
      if (!(await hash.verify(room.passwordHash, password))) {
        return response.status(403).json({ success: false, message: 'incorrect_password' })
      }
    }

    if (getViewerCount(room.slug) > 1) {
      return response.status(409).json({ success: false, message: 'room_not_empty' })
    }

    await removeRoom(room)
    return response.json({ success: true })
  }

  /**
   * POST /api/rooms/:slug/subtitle — upload an SRT/VTT for a room. Works for
   * every room type: file rooms load it as an external subtitle track, legacy
   * external rooms render it as an overlay. Replaces any previous subtitle and
   * notifies the room over the socket.
   */
  async uploadSubtitle(ctx: HttpContext) {
    const { request, response } = ctx
    const room = await findRoomForUser(ctx.params.slug, this.user(ctx))
    if (!room) return roomNotFound(response)
    if (!(await canDo(this.user(ctx), room, 'subtitles'))) {
      return response.status(403).json({ success: false, message: 'no_permission' })
    }

    const subtitle = request.file('subtitle', {
      size: await subtitleSizeLimit(),
      extnames: SUBTITLE_EXTENSIONS,
    })
    if (!subtitle) return response.status(400).json({ success: false, message: 'no_subtitle_file' })
    if (!subtitle.isValid) {
      return response
        .status(400)
        .json({ success: false, message: subtitle.errors[0]?.message ?? 'subtitle_rejected' })
    }

    // Kept when a copied room (share link) still uses the same file.
    if (room.subtitleFilename) await unlinkSubtitleIfUnused(room.subtitleFilename, room.id)

    const ext = (subtitle.extname || 'srt').toLowerCase()
    // Random part: /subtitles is public (libmpv loads it by URL without a
    // token), so the name must not be guessable from the slug.
    const filename = `${room.slug}-${randomUUID().slice(0, 12)}.${ext}`
    const destPath = app.makePath('storage/subtitles', filename)
    try {
      await subtitle.move(app.makePath('storage/subtitles'), { name: filename, overwrite: true })
    } catch {
      return response.status(500).json({ success: false, message: 'subtitle_save_failed' })
    }

    /* Normalize the stored bytes to UTF-8 so Arabic (and other non-Latin)
       subtitles aren't shown as symbols. Best-effort: a read/write hiccup must
       not fail the upload — the original file is still usable. */
    try {
      const original = await readFile(destPath)
      const normalized = normalizeSubtitleToUtf8(original)
      if (!normalized.equals(original)) await writeFile(destPath, normalized)
    } catch {
      /* leave the file as uploaded */
    }

    room.subtitleFilename = filename
    /* A new subtitle is a fresh sync baseline — drop any prior timing offset. */
    room.subtitleOffset = 0
    await room.save()
    io?.to(room.slug).emit('subtitle_changed', { filename })
    io?.to(room.slug).emit('subtitle_settings_changed', {
      offset: 0,
      weight: room.subtitleWeight ?? 500,
      size: room.subtitleSize ?? 28,
    })

    return response.json({ success: true, data: { filename } })
  }

  /**
   * POST /api/rooms/:slug/voice — upload a recorded chat voice clip.
   *
   * The clip rides the multipart body (field `voice`); its metadata (sender
   * `name`, `durationMs`, client `clientId`) comes on the query string so it is
   * parsed independently of the multipart stream. The clip is stored under
   * `public/voice/` (served statically at `/voice/:filename`) and the same call
   * broadcasts the voice chat message to the room over the socket — so the
   * upload is the whole delivery (the client does no separate socket send).
   * Returns the stored filename.
   */
  async voice(ctx: HttpContext) {
    const { request, response } = ctx
    const room = await findRoomForUser(ctx.params.slug, this.user(ctx))
    if (!room) return roomNotFound(response)

    const clip = request.file('voice', { size: await voiceSizeLimit(), extnames: VOICE_EXTENSIONS })
    if (!clip) return response.status(400).json({ success: false, message: 'no_voice_file' })
    if (!clip.isValid) {
      return response
        .status(400)
        .json({ success: false, message: clip.errors[0]?.message ?? 'voice_rejected' })
    }

    const ext = (clip.extname || 'm4a').toLowerCase()
    const filename = `${room.slug}-${randomUUID()}.${ext}`
    const dir = app.makePath('public/voice')
    try {
      await mkdir(dir, { recursive: true })
      await clip.move(dir, { name: filename, overwrite: true })
    } catch {
      return response.status(500).json({ success: false, message: 'voice_save_failed' })
    }

    const durationRaw = Number(request.input('durationMs'))
    const durationMs = Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : null
    const clientId = String(request.input('clientId') ?? '').trim() || undefined
    const name = String(request.input('name') ?? '').trim()

    broadcastVoiceMessage(room.slug, {
      name,
      audioUrl: filename,
      durationMs,
      clientId,
      userId: this.user(ctx)?.id ?? null,
    })

    return response.json({ success: true, data: { filename } })
  }

  /** Derives a unique slug from a room name, mirroring the web controller. */
  /**
   * POST /api/rooms/:slug/source — adds the first video to an `empty` room
   * (host only). Body: `{ roomType: 'download', videoUrl }`, `{ roomType:
   * 'torrent', magnet }`, `{ roomType: 'youtube', videoUrl }`, or multipart
   * `video` (upload). Downloads/torrents answer with a `jobId` to poll on
   * GET /api/rooms/download/:jobId; the others answer with the room. When the
   * video is in, the room becomes that type and viewers get `room_video_ready`.
   */
  async setSource(ctx: HttpContext) {
    const { request, response } = ctx
    const fail = (message: string, status = 422) => response.status(status).json({ success: false, message })
    const user = this.user(ctx)
    if (!user) return fail('unauthenticated', 401)
    const room = await findRoomForUser(ctx.params.slug, user)
    if (!room) return roomNotFound(response)
    if (!(await canDo(user, room, 'add'))) return fail('no_permission', 403)
    // A room that already has a video is only changed when asked to.
    const replace = request.input('replace') === true || request.input('replace') === 'true'
    if (room.roomType !== 'empty' && !replace) return fail('room_has_video')
    // Replacing deletes the old video, so it also needs the `edit` privilege.
    if (room.roomType !== 'empty' && !(await canDo(user, room, 'edit'))) return fail('no_permission', 403)
    if (room.roomType === 'tv' || room.roomType === 'external') return fail('room_has_video')

    const roomId = room.id
    // Re-checked when a background job finishes: the room may have been
    // deleted or filled by another request meanwhile.
    const stillEmpty = async () => {
      const target = await Room.find(roomId)
      if (!target) throw new Error('room_not_found')
      if (target.roomType !== 'empty' && !replace) throw new Error('room_has_video')
      return target
    }
    // `target` still holds the old source when this runs: free it first.
    const done = async (target: Room, apply: (r: Room) => void) => {
      if (target.roomType !== 'empty') {
        const old = await Room.findOrFail(target.id)
        await releaseRoomSource(old, { replacing: true })
        target.torrentDir = null
        target.magnet = null
        target.externalUrl = null
        target.videoFilename = ''
        target.merge({ streamKind: null, streamSource: null, streamRef: null, streamHeaders: null, streamRelay: false })
      }
      apply(target)
      await target.save()
      roomVideoReady(target.slug, target.roomType)
    }

    // A room created as `stream` stays one: links are streamed, nothing else.
    const streamOnly = room.videoMode === 'stream'

    // ---- upload --------------------------------------------------------
    const video = request.file('video', { size: await videoSizeLimit(), extnames: await videoExtensions() })
    if (video) {
      if (streamOnly) return fail('room_stream_only')
      if (!video.isValid) return fail(video.errors[0]?.message ?? 'The uploaded file is not a supported video.')
      const filename = `${room.slug}-${randomUUID().slice(0, 8)}.${(video.extname || 'mp4').toLowerCase()}`
      try {
        await video.move(app.makePath('storage/videos'), { name: filename, overwrite: false })
      } catch {
        return fail('The video could not be saved. Please try again.', 500)
      }
      await done(room, (r) => {
        r.videoFilename = filename
        r.roomType = 'upload'
      })
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    let roomType = String(request.input('roomType') ?? '')
    const videoUrl = typeof request.input('videoUrl') === 'string' ? directVideoUrl(request.input('videoUrl').trim()) : ''
    const magnet = typeof request.input('magnet') === 'string' ? request.input('magnet').trim() : ''
    const deviceId = request.header('x-device-id') ?? null
    if (streamOnly) {
      if (roomType === 'download' && videoUrl) roomType = 'stream'
      else if (roomType !== 'stream') return fail('room_stream_only')
    }

    // ---- stream link (direct from the site) -------------------------------
    if (roomType === 'stream') {
      if (!(await getSetting<boolean>('stream', 'enabled'))) return fail('stream_disabled')
      let pick: Awaited<ReturnType<typeof streamFieldsFor>>
      try {
        pick = await streamFieldsFor({
          videoUrl,
          streamSource: request.input('streamSource') || null,
          streamRef: typeof request.input('streamRef') === 'string' ? request.input('streamRef') : null,
        })
      } catch (error) {
        return fail(error instanceof SourceError ? error.key : 'stream_bad_link')
      }
      await done(room, (r) => {
        r.merge({ ...pick.fields, roomType: 'stream' })
      })
      await saveScriptSubtitle(room, pick.subtitle)
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    // ---- youtube (streamed, nothing to download) -------------------------
    if (roomType === 'youtube') {
      if (!(await getSetting<boolean>('youtube', 'enabled'))) return fail('youtube_disabled')
      if (!videoUrl || !isYoutubeUrl(videoUrl)) return fail('Please paste a YouTube link.')
      try {
        await resolveYoutubeStream(room.slug, videoUrl)
      } catch {
        return fail('That YouTube link could not be used.')
      }
      await done(room, (r) => {
        r.externalUrl = videoUrl
        r.roomType = 'youtube'
      })
      return response.json({ success: true, data: { room: await this.serialize(room) } })
    }

    // ---- torrent (clients stream the swarm) ------------------------------
    if (roomType === 'torrent') {
      if (!magnet) return fail('Please paste a magnet link.')
      try {
        const jobId = startTorrentRoom({
          name: room.name,
          password: null,
          magnet,
          deviceId,
          groupId: room.groupId,
          createdBy: user.id,
          attach: async ({ videoFilename, torrentDir, magnet: m }) => {
            const target = await stillEmpty()
            await done(target, (r) => {
              r.videoFilename = videoFilename
              r.torrentDir = torrentDir
              r.magnet = m
              r.roomType = 'torrent'
            })
            return target.slug
          },
        })
        return response.json({ success: true, data: { jobId } })
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'That magnet link could not be used.')
      }
    }

    // ---- download from a link to the server ------------------------------
    if (roomType === 'download') {
      if (!videoUrl) return fail('Please choose a video file or paste a link.')
      if (isYoutubeUrl(videoUrl)) return fail('episode_link_unsupported')
      let downloadUrl = videoUrl
      if (isTelegramUrl(videoUrl)) {
        if (!(await getSetting<boolean>('telegram', 'enabled'))) return fail('telegram_disabled')
        try {
          downloadUrl = await resolveTelegramPost(videoUrl)
        } catch (error) {
          return fail(error instanceof TelegramError ? error.message : 'telegram_resolve_failed')
        }
      }
      try {
        const jobId = startUrlDownload({
          name: room.name,
          password: null,
          url: downloadUrl,
          deviceId,
          groupId: room.groupId,
          createdBy: user.id,
          finish: async (file) => {
            let target: Room
            try {
              target = await stillEmpty()
            } catch (error) {
              await file.discard()
              throw error
            }
            const filename = await file.place(`${target.slug}-${randomUUID().slice(0, 8)}.${file.ext}`)
            await done(target, (r) => {
              r.videoFilename = filename
              r.roomType = 'download'
            })
            return { redirectTo: `/room/${target.slug}`, roomId: target.id, roomHasPassword: target.hasPassword }
          },
        })
        return response.json({ success: true, data: { jobId } })
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'That link could not be used.')
      }
    }

    return fail('Please choose a video file or paste a link.')
  }

  /**
   * POST /api/rooms/:slug/stream/refresh — a member's player could not open a
   * `stream` room's link (expired). The server asks the source script for a
   * fresh one (at most once a minute per room); when it changed, every viewer
   * gets `room_video_ready` and reloads. Pasted links can't be refreshed.
   */
  async refreshStream(ctx: HttpContext) {
    const { response } = ctx
    const room = await findRoomForUser(ctx.params.slug, this.user(ctx))
    if (!room) return roomNotFound(response)
    if (room.roomType !== 'stream') return response.status(422).json({ success: false, message: 'not_a_stream_room' })
    try {
      const changed = await refreshStream(room)
      if (changed) roomVideoReady(room.slug, room.roomType)
      return response.json({ success: true, data: { changed } })
    } catch (error) {
      return response
        .status(502)
        .json({ success: false, message: error instanceof SourceError ? error.key : 'source_unavailable' })
    }
  }

  private async uniqueSlug(name: string): Promise<string> {
    const base = slugify(name) || 'room'
    let slug = base
    while (await Room.findBy('slug', slug)) {
      slug = `${base}-${Math.random().toString(36).slice(2, 6)}`
    }
    return slug
  }
}
