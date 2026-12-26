import { mobyEnabled, mobyModel } from '#services/moby_ai'
import { saveScriptSubtitle, streamFieldsFor } from '#services/stream_rooms'
import { SourceError } from '#services/sources/errors'
import { normalizeLang, translator } from '#services/i18n'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import Room from '#models/room'
import User from '#models/user'
import Group from '#models/group'
import { authEnforced, canManageRoom, findRoomForUser, isMember, isRoomHost, userGroupIds } from '#services/access'
import { canDeleteRoom, canDo } from '#services/room_permissions'
import { removeRoom, unlinkSubtitleIfUnused } from '#services/room_remover'
import { directVideoUrl } from '#services/drive_link'
import { resolveTelegramPost, isTelegramUrl, TelegramError } from '#services/telegram_resolver'
import { webSocketToken } from '#services/web_socket_token'
import { getSetting } from '#services/app_settings'
import { videoSizeLimit, videoExtensions, subtitleSizeLimit } from '#services/upload_limits'
import AppVersion from '#models/app_version'
import { createRoomValidator } from '#validators/room'
import { getViewerCount, io } from '#start/socket'
import { startUrlDownload, getJob } from '#services/video_downloader'
import { isYoutubeUrl } from '#services/youtube_downloader'
import { resolveYoutubeStream } from '#services/youtube_stream'
import { searchOpenSubtitles, downloadOpenSubtitle } from '#services/opensubtitles'
import {
  startTorrentRoom,
  startMagnetDownload,
  getTorrentJob,
} from '#services/torrent_streamer'
import app from '@adonisjs/core/services/app'
import hash from '@adonisjs/core/services/hash'
import type { HttpContext } from '@adonisjs/core/http'

/** Accepted extensions for subtitle uploads. */
const SUBTITLE_EXTENSIONS = ['srt', 'vtt']
/** 2 MB is generous for a subtitle file — feature-length tracks are ~80 KB. */

/**
 * Accepted video container extensions for uploaded room videos.
 */

/**
 * Per-file upload ceiling — comfortably covers a full-length movie. Kept in
 * step with the `multipart.limit` in `config/bodyparser.ts`.
 */

/**
 * Builds a URL-safe slug from a free-text room name. Dependency-free so the
 * exact transformation is obvious: lower-cased, non-alphanumerics collapsed
 * to single hyphens, trimmed, and capped in length.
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
 * RoomsController renders the public-facing pages of the watch party and
 * owns the lifecycle of a room: creating one (with an uploaded video and an
 * optional password), gating entry behind that password, and deleting the
 * room together with its video file once everyone has finished watching.
 */
/** The signed-in website user (session), or null. */
function webUser(auth: HttpContext['auth']): User | null {
  return (auth.use('web').user as User | undefined) ?? null
}

/** The caller's groups, for the create form's group picker. */
async function groupsOf(user: User | null) {
  if (!user) return []
  const ids = [...(await userGroupIds(user.id))]
  return ids.length ? Group.query().whereIn('id', ids).orderBy('name', 'asc') : []
}

export default class RoomsController {
  /**
   * Home page — the app's Groups screen: my groups (the list itself is loaded
   * by public/js/groups.js from /api/groups), or the Google sign-in.
   */
  async index({ view, auth, session }: HttpContext) {
    const user = webUser(auth)
    // The newest published Android build, so the header can offer a direct
    // APK download. Null when nothing has been published yet (button hidden).
    const latestApp = await AppVersion.latestPublished()
    return view.render('home', {
      latestApp,
      user,
      signInRequired: !user && authEnforced(),
      googleClientId: await getSetting<string>('google', 'web_client_id'),
      wsToken: await webSocketToken(user, session),
    })
  }

  /**
   * Session key under which a successful password unlock is remembered, so a
   * visitor only has to enter a room's password once per session. Keyed by id
   * so it can also be set from a download job, where only the id is at hand.
   */
  private unlockKey(roomId: number): string {
    return `room_unlocked_${roomId}`
  }

  /**
   * Session flag set the first time a visitor opens a room in this session.
   * Stops the view counter from incrementing on every page refresh.
   */
  private viewedKey(roomId: number): string {
    return `room_viewed_${roomId}`
  }

  /**
   * Room page — the synchronized video player for a single room.
   * The room page always loads; password-protected rooms handle the
   * unlock through a client-side overlay instead of a separate page.
   */
  async show({ params, view, response, session, auth }: HttpContext) {
    const user = webUser(auth)
    const room = await findRoomForUser(params.slug, user)

    if (!room) {
      response.status(404)
      return view.render('not_found', { slug: params.slug })
    }

    const roomUnlocked = !room.hasPassword || session.get(this.unlockKey(room.id)) === true

    /**
     * Bump the persistent view counter the first time this session opens
     * the room. Refreshes inside the same session don't count — this gives
     * a more honest "people who've watched" number than a raw hit counter.
     *
     * Wrapped in try/catch so a schema mismatch (e.g. an unrun migration)
     * can never take down the whole room page over a non-critical counter.
     */
    if (roomUnlocked && session.get(this.viewedKey(room.id)) !== true) {
      try {
        room.viewCount = (room.viewCount ?? 0) + 1
        await room.save()
        session.put(this.viewedKey(room.id), true)
      } catch {
        /* counter update failed — swallow so the room still renders */
      }
    }

    // Empty rooms: only the host sees "Add video".
    // The host adds the video to an empty room, or deletes the room's video.
    const isHost = user ? await isRoomHost(user, room) : false
    return view.render('room', {
      room,
      roomUnlocked,
      isHost,
      mobyOn: await mobyEnabled(),
      mobyModel: await mobyModel(),
      wsToken: await webSocketToken(user, session),
    })
  }

  /**
   * Create-room page — the form for naming a room, uploading its video and
   * optionally protecting it with a password.
   */
  async create({ view, auth, session }: HttpContext) {
    const user = webUser(auth)
    return view.render('pages/create_room', {
      groups: await groupsOf(user),
      user,
      latestApp: await AppVersion.latestPublished(),
      wsToken: await webSocketToken(user, session),
      // Upload limits from the admin settings, for the file picker's hint.
      maxVideoSize: (await videoSizeLimit()).toUpperCase(),
      videoExts: await videoExtensions(),
    })
  }

  /**
   * Persists a new room. Its video arrives one of two ways:
   *
   * - an **uploaded file**, stored under `storage/videos/` and the room row
   *   inserted right away; or
   * - a **pasted link**, which is handed to a background download job — the
   *   room is created by that job once the bytes are on disk, and this
   *   request only returns the `jobId` the browser polls for progress.
   *
   * The create page submits over XHR, so failures are returned as JSON when
   * the request is an AJAX request and as a flash + redirect otherwise.
   */
  async store({ request, response, session, auth }: HttpContext) {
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
      thumbnail,
      streamSource,
      streamRef,
      // `maxHeight` is validated like the API, but the website streams YouTube
      // links instead of downloading them, so no website flow uses it.
    } = await request.validateUsing(createRoomValidator)
    // A Google Drive share link becomes the direct file link.
    const videoUrl = directVideoUrl(rawVideoUrl)
    // Same per-browser id the website's /api calls send (public/js/ui.js), so a
    // download/torrent started here shows in the operations panel.
    const deviceId = request.header('x-device-id') ?? null
    // Catalogue details (poster + IMDB id) carried from the Browse pages.
    const meta = { imdbId: imdbId ?? null, thumbnail: thumbnail ?? null }
    const MAX_VIDEO_SIZE = await videoSizeLimit()
    const VIDEO_EXTENSIONS = await videoExtensions()
    const wantsJson = request.ajax()

    /** Reports a failure through whichever channel the client expects. */
    const fail = (message: string) => {
      if (wantsJson) return response.status(422).json({ error: message })
      session.flash('error', message)
      return response.redirect().back()
    }

    // Every room lives in one of the creator's groups (legacy open mode: the
    // Legacy group, as before accounts existed).
    const user = webUser(auth)
    let groupId: number | null
    if (user) {
      if (!requestedGroupId) return fail('Please choose a group.')
      if (!(await isMember(user.id, requestedGroupId))) return fail('That group was not found.')
      groupId = requestedGroupId
    } else {
      groupId = (await Group.query().where('is_legacy', true).first())?.id ?? null
    }
    const owner = { groupId, createdBy: user?.id ?? null }

    /**
     * Stream flow — a direct link on another site. Nothing is downloaded:
     * each viewer's player opens the link (or /ext/:slug when relayed).
     */
    if (roomType === 'stream') {
      if (!(await getSetting<boolean>('stream', 'enabled'))) return fail('Stream rooms are turned off.')
      let pick
      try {
        pick = await streamFieldsFor({ videoUrl, streamSource, streamRef })
      } catch (error) {
        const t = translator(normalizeLang(request.plainCookie('wp_lang', { encoded: false })))
        const key = error instanceof SourceError ? error.key : 'stream_bad_link'
        return fail(t('app.' + key.replace(/_([a-z])/g, (_m: string, c: string) => c.toUpperCase())))
      }
      const base = slugify(name) || 'room'
      let slug = base
      while (await Room.findBy('slug', slug)) {
        slug = `${base}-${Math.random().toString(36).slice(2, 6)}`
      }
      const room = await Room.create({
        name,
        slug,
        videoFilename: '',
        thumbnailFilename: meta.thumbnail ?? '',
        roomType: 'stream',
        isUserCreated: true,
        ...owner,
        ...pick.fields,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: meta.imdbId,
      })
      await saveScriptSubtitle(room, pick.subtitle)
      if (room.hasPassword) session.put(this.unlockKey(room.id), true)
      if (wantsJson) return response.json({ redirectTo: `/room/${room.slug}` })
      return response.redirect(`/room/${room.slug}`)
    }

    /**
     * YouTube flow — a YouTube link is *streamed*, never downloaded. The watch
     * URL is stored on the room and resolved on demand to a direct googlevideo
     * stream, which the server proxies (with Range support) over `/youtube/:slug`
     * so every client plays it as an ordinary synced video. Handles both an
     * explicit `youtube` roomType and a YouTube link pasted into the "download
     * from link" field. The room is created synchronously (nothing to download),
     * so we resolve once up front to validate the link and warm the cache; a link
     * that can't be resolved never leaves a dead room behind.
     */
    if (roomType === 'youtube' || (roomType === 'download' && videoUrl && isYoutubeUrl(videoUrl))) {
      if (!(await getSetting<boolean>('youtube', 'enabled'))) return fail('YouTube rooms are turned off.')
      if (!videoUrl || !isYoutubeUrl(videoUrl)) return fail('Please paste a YouTube link.')

      const base = slugify(name) || 'room'
      let slug = base
      while (await Room.findBy('slug', slug)) {
        slug = `${base}-${Math.random().toString(36).slice(2, 6)}`
      }

      const room = await Room.create({
        name,
        slug,
        videoFilename: '',
        externalUrl: videoUrl,
        thumbnailFilename: meta.thumbnail ?? '',
        roomType: 'youtube',
        isUserCreated: true,
        ...owner,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: meta.imdbId,
      })

      try {
        await resolveYoutubeStream(slug, videoUrl)
      } catch {
        await room.delete()
        return fail('That YouTube link could not be streamed. Is yt-dlp installed on the server?')
      }

      // The creator already knows the password — unlock the room for them.
      if (room.hasPassword) {
        session.put(this.unlockKey(room.id), true)
      }

      if (wantsJson) return response.json({ redirectTo: `/room/${room.slug}` })
      session.flash('success', `Room "${room.name}" is ready.`)
      return response.redirect(`/room/${room.slug}`)
    }

    /**
     * Download flow — the room is not created here; the background job
     * creates it once the video has finished downloading.
     */
    if (roomType === 'download') {
      // A magnet in the download flow is fully fetched by the server (then
      // served as a file room), unlike the `torrent` flow which streams it.
      let jobId: string
      if (magnet) {
        try {
          jobId = startMagnetDownload({ name, password: password ?? null, magnet, reactions: reactions ?? null, category: category ?? null, ...meta, deviceId, ...owner })
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'That magnet link could not be used.')
        }
      } else {
        if (!videoUrl) {
          return fail('Please paste a link or a magnet.')
        }
        // Public Telegram post → its direct video file (Settings → Telegram).
        let downloadUrl = videoUrl
        if (isTelegramUrl(videoUrl)) {
          if (!(await getSetting<boolean>('telegram', 'enabled'))) return fail('Telegram links are turned off.')
          try {
            downloadUrl = await resolveTelegramPost(videoUrl)
          } catch (error) {
            return fail(error instanceof TelegramError ? error.message : 'The Telegram post could not be read.')
          }
        }
        try {
          jobId = startUrlDownload({ name, password: password ?? null, url: downloadUrl, reactions: reactions ?? null, category: category ?? null, ...meta, deviceId, ...owner })
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'That link could not be used.')
        }
      }

      if (wantsJson) {
        return response.json({ jobId })
      }
      return fail('Creating a room from a link requires JavaScript to be enabled.')
    }

    /**
     * Torrent flow — like the download flow, the room is created by a
     * background job (once swarm metadata arrives), and this request only
     * hands back the `jobId` the browser polls. Playback then streams the
     * file from the swarm via `/stream/:slug`.
     */
    if (roomType === 'torrent') {
      if (!magnet) {
        return fail('Please paste a magnet link.')
      }
      let jobId: string
      try {
        jobId = startTorrentRoom({ name, password: password ?? null, magnet, reactions: reactions ?? null, category: category ?? null, ...meta, deviceId, ...owner })
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'That magnet link could not be used.')
      }

      if (wantsJson) {
        return response.json({ jobId })
      }
      return fail('Creating a room from a magnet link requires JavaScript to be enabled.')
    }

    /**
     * Play-locally flow — same as the app's: no server file is needed, every
     * viewer supplies their own copy and only playback is synced. The creator
     * MAY also upload the file (`video`) so viewers without it can stream it.
     */
    if (roomType === 'local') {
      const localBase = slugify(name) || 'room'
      let localSlug = localBase
      while (await Room.findBy('slug', localSlug)) {
        localSlug = `${localBase}-${Math.random().toString(36).slice(2, 6)}`
      }
      let localFilename = ''
      const localVideo = request.file('video', { size: MAX_VIDEO_SIZE, extnames: VIDEO_EXTENSIONS })
      if (localVideo) {
        if (!localVideo.isValid) {
          return fail(localVideo.errors[0]?.message ?? 'The uploaded file is not a supported video.')
        }
        localFilename = `${localSlug}.${(localVideo.extname || 'mp4').toLowerCase()}`
        try {
          await localVideo.move(app.makePath('storage/videos'), { name: localFilename, overwrite: true })
        } catch {
          return fail('The video could not be saved. Please try again.')
        }
      }
      const localRoom = await Room.create({
        name,
        slug: localSlug,
        videoFilename: localFilename,
        thumbnailFilename: meta.thumbnail ?? '',
        roomType: 'local',
        isUserCreated: true,
        ...owner,
        passwordHash: password ? await hash.make(password) : null,
        reactions: reactions ?? null,
        category: category ?? null,
        imdbId: meta.imdbId,
      })
      if (localRoom.hasPassword) session.put(this.unlockKey(localRoom.id), true)
      if (wantsJson) return response.json({ redirectTo: `/room/${localRoom.slug}` })
      return response.redirect(`/room/${localRoom.slug}`)
    }

    /**
     * Upload flow — the visitor supplied a file directly.
     */
    const video = request.file('video', { size: MAX_VIDEO_SIZE, extnames: VIDEO_EXTENSIONS })

    if (!video) {
      return fail('Please choose a video file to upload.')
    }
    if (!video.isValid) {
      return fail(video.errors[0]?.message ?? 'The uploaded file is not a supported video.')
    }

    /**
     * Derive a unique slug from the room name, appending a short random
     * suffix on the rare chance the base slug is already taken.
     */
    const base = slugify(name) || 'room'
    let slug = base
    while (await Room.findBy('slug', slug)) {
      slug = `${base}-${Math.random().toString(36).slice(2, 6)}`
    }

    /**
     * The slug is unique, so a slug-based filename is unique too — which
     * keeps `storage/videos/` readable and collision-free.
     */
    const videoFilename = `${slug}.${(video.extname || 'mp4').toLowerCase()}`
    try {
      await video.move(app.makePath('storage/videos'), {
        name: videoFilename,
        overwrite: true,
      })
    } catch {
      return fail('The video could not be saved. Please try again.')
    }

    const room = await Room.create({
      name,
      slug,
      videoFilename,
      thumbnailFilename: meta.thumbnail ?? '',
      roomType: 'upload',
      isUserCreated: true,
      ...owner,
      passwordHash: password ? await hash.make(password) : null,
      reactions: reactions ?? null,
      category: category ?? null,
      imdbId: meta.imdbId,
    })

    /**
     * The creator already knows the password — unlock the room for them so
     * they are not immediately challenged for it.
     */
    if (room.hasPassword) {
      session.put(this.unlockKey(room.id), true)
    }

    if (wantsJson) {
      return response.json({ redirectTo: `/room/${room.slug}` })
    }

    session.flash('success', `Room "${room.name}" is ready.`)
    return response.redirect(`/room/${room.slug}`)
  }

  /**
   * Progress endpoint for a link-based room creation. The browser polls this
   * while the server downloads the video and reads the running byte count to
   * drive its progress bar. The room only exists once the job reports `done`,
   * at which point `redirectTo` points at it.
   */
  async downloadProgress({ params, response, session }: HttpContext) {
    const jobId = String(params.jobId)

    /**
     * Torrent rooms share this poll. The job reaches `done` (with its slug)
     * once swarm metadata is in and the room row exists; the poller then
     * redirects to `/room/:slug`.
     */
    const torrentJob = getTorrentJob(jobId)
    if (torrentJob) {
      /** Turn the service's stable error keys into readable text for the web UI. */
      const torrentErrorText: Record<string, string> = {
        torrent_invalid_magnet: 'That does not look like a valid magnet link.',
        torrent_timeout:
          'Could not reach any peers for that magnet — it may have no seeders right now, or this server cannot make outbound BitTorrent connections.',
        torrent_no_video: 'No playable video was found in that torrent.',
        torrent_failed: 'That torrent could not be opened.',
      }
      return response.json({
        status: torrentJob.status,
        percent: torrentJob.percent,
        bytesDownloaded: torrentJob.bytesDownloaded,
        totalBytes: torrentJob.totalBytes,
        error: torrentJob.error ? (torrentErrorText[torrentJob.error] ?? torrentJob.error) : null,
        // The raw key too, so the page can show it in the visitor's language.
        errorKey: torrentJob.error,
        redirectTo: torrentJob.slug ? `/room/${torrentJob.slug}` : null,
      })
    }

    const job = getJob(jobId)
    if (!job) {
      return response
        .status(404)
        .json({ status: 'error', error: 'That download is no longer available.' })
    }

    /**
     * The creator already knows any password they set, so unlock the finished
     * room for them in this session — exactly as the upload flow does.
     */
    if (job.status === 'done' && job.roomHasPassword && job.roomId !== null) {
      session.put(this.unlockKey(job.roomId), true)
    }

    return response.json({
      status: job.status,
      percent: job.percent,
      bytesDownloaded: job.bytesDownloaded,
      totalBytes: job.totalBytes,
      error: job.error,
      errorKey: job.error,
      redirectTo: job.redirectTo,
    })
  }

  /**
   * Verifies a room password and, on success, remembers the unlock in the
   * session so the visitor can enter the room. Supports both form POST
   * (redirect) and XHR (JSON) requests.
   */
  async unlock({ params, request, response, session, auth }: HttpContext) {
    const room = await findRoomForUser(params.slug, webUser(auth))
    if (!room) {
      if (request.ajax()) {
        return response.status(404).json({ error: 'Room not found.' })
      }
      return response.redirect('/')
    }

    const password = String(request.input('password') ?? '')
    if (room.passwordHash && (await hash.verify(room.passwordHash, password))) {
      session.put(this.unlockKey(room.id), true)
      if (request.ajax()) {
        return response.json({ success: true })
      }
      return response.redirect(`/room/${room.slug}`)
    }

    if (request.ajax()) {
      return response.status(403).json({ error: 'Incorrect password.' })
    }
    session.flash('error', 'Incorrect password — please try again.')
    return response.redirect().back()
  }

  /**
   * Updates a room's name and/or password. Protected rooms require the
   * current password. Returns JSON since this is an XHR endpoint.
   */
  async update({ params, request, response, auth }: HttpContext) {
    const room = await findRoomForUser(params.slug, webUser(auth))
    if (!room) {
      return response.status(404).json({ error: 'That room no longer exists.' })
    }

    const editor = webUser(auth)
    if (editor && !(await canManageRoom(editor, room))) {
      return response.status(403).json({ error: 'Only the room creator or the group owner can edit this room.' })
    }

    if (room.hasPassword) {
      const currentPassword = String(request.input('currentPassword') ?? '')
      if (!(await hash.verify(room.passwordHash!, currentPassword))) {
        return response.status(403).json({ error: 'Current password is incorrect.' })
      }
    }

    const name = String(request.input('name') ?? room.name).trim().slice(0, 80)
    if (name.length < 2) {
      return response.status(422).json({ error: 'Room name must be at least 2 characters.' })
    }

    const newPassword = request.input('password')
    if (typeof newPassword === 'string' && newPassword.length > 0) {
      if (newPassword.length < 4) {
        return response.status(422).json({ error: 'Password must be at least 4 characters.' })
      }
      room.passwordHash = await hash.make(newPassword)
    }

    room.name = name

    const reactions = String(request.input('reactions') ?? '').trim()
    if (reactions) {
      let parsed: unknown
      try {
        parsed = JSON.parse(reactions)
      } catch {
        return response.status(422).json({ error: 'Reactions list could not be read.' })
      }
      if (!Array.isArray(parsed)) {
        return response.status(422).json({ error: 'Reactions must be a list.' })
      }
      const cleaned = parsed
        .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
        .slice(0, 8)
      if (cleaned.length === 0) {
        return response.status(422).json({ error: 'Pick at least one reaction.' })
      }
      /**
       * Re-stringify the cleaned array so what's saved is always valid JSON
       * with no extra whitespace, even if the client sent a noisier payload.
       */
      room.reactions = JSON.stringify(cleaned)
    }

    await room.save()

    return response.json({
      success: true,
      name: room.name,
      reactions: room.reactionsList,
    })
  }

  /**
   * Deletes a room and its video file. Protected rooms require the correct
   * password, and any room can only be deleted once nobody else is watching.
   */
  async destroy({ params, request, response, session, auth }: HttpContext) {
    const room = await findRoomForUser(params.slug, webUser(auth))
    if (!room) {
      session.flash('error', 'That room no longer exists.')
      return response.redirect('/')
    }

    /**
     * A protected room can only be torn down by someone who knows its
     * password.
     */
    /* The room's creator, its group owner, or a member allowed to delete it. */
    if (!(await canDeleteRoom(webUser(auth), room))) {
      session.flash('error', "The room creator hasn't allowed you to delete this room.")
      return response.redirect().back()
    }

    if (room.passwordHash) {
      const password = String(request.input('password') ?? '')
      if (!(await hash.verify(room.passwordHash, password))) {
        session.flash('error', 'Incorrect password — the room was not deleted.')
        return response.redirect().back()
      }
    }

    /**
     * Refuse the deletion while other people are still watching. The
     * requester counts as one viewer, so anything above one means others
     * are present.
     */
    if (getViewerCount(room.slug) > 1) {
      session.flash('error', 'Someone is still watching — wait until the room is empty.')
      return response.redirect().back()
    }

    session.forget(this.unlockKey(room.id))
    await removeRoom(room)

    session.flash('success', `Room "${room.name}" and its video were deleted.`)
    return response.redirect('/')
  }

  /**
   * Uploads a subtitle file (SRT or VTT) for a room. The file is stored
   * server-side and served from `/subtitles/:filename`: file rooms load it as
   * an external subtitle track, while legacy external rooms render it as an
   * overlay on the iframe (cross-origin embeds cannot host their own
   * `<track>`). Replaces any previous subtitle.
   */
  async uploadSubtitle({ params, request, response, auth }: HttpContext) {
    const room = await findRoomForUser(params.slug, webUser(auth))
    if (!room) {
      return response.status(404).json({ error: 'That room no longer exists.' })
    }
    if (!(await canDo(webUser(auth), room, 'subtitles'))) {
      return response.status(403).json({ error: 'The room creator has not allowed you to change the room subtitle.' })
    }

    const subtitle = request.file('subtitle', {
      size: await subtitleSizeLimit(),
      extnames: SUBTITLE_EXTENSIONS,
    })
    if (!subtitle) {
      return response.status(400).json({ error: 'Please choose an .srt or .vtt file.' })
    }
    if (!subtitle.isValid) {
      return response
        .status(400)
        .json({ error: subtitle.errors[0]?.message ?? 'That subtitle file was rejected.' })
    }

    /**
     * Replace any previous subtitle on disk before moving the new one in.
     * A failure to delete is not fatal — the new file uses a slug-based
     * name and will overwrite the old one regardless.
     */
    // Kept when a copied room (share link) still uses the same file.
    if (room.subtitleFilename) await unlinkSubtitleIfUnused(room.subtitleFilename, room.id)

    const ext = (subtitle.extname || 'srt').toLowerCase()
    // Random part: /subtitles is public, so names must not be guessable.
    const filename = `${room.slug}-${randomUUID().slice(0, 12)}.${ext}`
    try {
      await subtitle.move(app.makePath('storage/subtitles'), {
        name: filename,
        overwrite: true,
      })
    } catch {
      return response
        .status(500)
        .json({ error: 'The subtitle file could not be saved. Please try again.' })
    }

    room.subtitleFilename = filename
    await room.save()

    /**
     * Tell everyone currently in the room there is a new subtitle to fetch.
     * Each client downloads it from `/subtitles/:filename` and starts
     * rendering cues against the virtual playhead.
     */
    io?.to(room.slug).emit('subtitle_changed', { filename })

    return response.json({ filename })
  }

  /**
   * Streams a subtitle file. The file lives under `storage/subtitles/`,
   * outside the public folder, so this controller endpoint is what makes it
   * reachable from the room page.
   */
  async streamSubtitle({ params, response }: HttpContext) {
    const filename = basename(String(params.filename ?? ''))
    if (!filename) {
      return response.status(404).send('Subtitle not found.')
    }

    const ext = filename.split('.').pop()?.toLowerCase() ?? ''
    if (!SUBTITLE_EXTENSIONS.includes(ext)) {
      return response.status(404).send('Subtitle not found.')
    }

    /**
     * `text/vtt` is the canonical type for both formats here — browsers
     * tolerate it for SRT too, and the client parses the content itself.
     */
    response.header('Content-Type', 'text/vtt; charset=utf-8')
    return response.download(app.makePath('storage/subtitles', filename))
  }

  /**
   * Searches OpenSubtitles for a room. The browser cannot call the legacy
   * OpenSubtitles API directly (CORS), so this proxies the request and returns
   * a trimmed list of candidates the room client renders. Pure read — no room
   * state changes, so any viewer may search.
   */
  async searchSubtitles({ params, request, response, auth }: HttpContext) {
    const room = await findRoomForUser(params.slug, webUser(auth))
    if (!room) {
      return response.status(404).json({ error: 'That room no longer exists.' })
    }

    const lang = String(request.input('lang', 'eng')).trim() || 'eng'
    const query = String(request.input('query', '')).trim()
    const imdbId = String(request.input('imdbId', '')).trim()
    const seasonRaw = Number.parseInt(String(request.input('season', '')), 10)
    const episodeRaw = Number.parseInt(String(request.input('episode', '')), 10)
    const season = Number.isFinite(seasonRaw) && seasonRaw > 0 ? seasonRaw : undefined
    const episode = Number.isFinite(episodeRaw) && episodeRaw > 0 ? episodeRaw : undefined

    if (query.length === 0 && imdbId.length === 0) {
      return response.status(400).json({ error: 'Type something to search for.' })
    }

    try {
      const results = await searchOpenSubtitles({ imdbId, query, season, episode, lang })
      /* Top matches only — already ranked by download count in the service. */
      return response.json({ results: results.slice(0, 40) })
    } catch {
      return response
        .status(502)
        .json({ error: 'Subtitle search is unavailable right now — try again shortly.' })
    }
  }

  /**
   * Personal subtitle: downloads one OpenSubtitles result and hands the text
   * back to this viewer only. Nothing is stored and the room is not changed,
   * so no privilege is needed (any member of the room may call it).
   */
  async personalSubtitle({ params, request, response, auth }: HttpContext) {
    const room = await findRoomForUser(params.slug, webUser(auth))
    if (!room) {
      return response.status(404).json({ error: 'That room no longer exists.' })
    }
    const downloadLink = String(request.input('downloadLink', '')).trim()
    if (downloadLink.length === 0) {
      return response.status(400).json({ error: 'No subtitle was selected.' })
    }
    let bytes: Buffer
    try {
      bytes = await downloadOpenSubtitle(downloadLink)
    } catch {
      return response.status(502).json({ error: 'That subtitle could not be downloaded — try another one.' })
    }
    response.header('Cache-Control', 'no-store')
    response.header('Content-Type', 'text/plain; charset=utf-8')
    return response.send(bytes.toString('utf8'))
  }

  /**
   * Attaches a subtitle chosen from a previous OpenSubtitles search. The server
   * downloads + gunzips + UTF-8-normalizes the file, stores it like an upload,
   * and broadcasts `subtitle_changed` so every viewer fetches it — mirroring
   * the manual upload path.
   */
  async attachSubtitle({ params, request, response, auth }: HttpContext) {
    const room = await findRoomForUser(params.slug, webUser(auth))
    if (!room) {
      return response.status(404).json({ error: 'That room no longer exists.' })
    }
    if (!(await canDo(webUser(auth), room, 'subtitles'))) {
      return response.status(403).json({ error: 'The room creator has not allowed you to change the room subtitle.' })
    }

    const downloadLink = String(request.input('downloadLink', '')).trim()
    const format = String(request.input('format', 'srt')).toLowerCase()
    const ext = SUBTITLE_EXTENSIONS.includes(format) ? format : 'srt'
    if (downloadLink.length === 0) {
      return response.status(400).json({ error: 'No subtitle was selected.' })
    }

    let bytes: Buffer
    try {
      bytes = await downloadOpenSubtitle(downloadLink)
    } catch {
      return response
        .status(502)
        .json({ error: 'That subtitle could not be downloaded — try another one.' })
    }

    /* Replace any previous subtitle on disk before writing the new one. */
    // Kept when a copied room (share link) still uses the same file.
    if (room.subtitleFilename) await unlinkSubtitleIfUnused(room.subtitleFilename, room.id)

    // Random part: /subtitles is public, so names must not be guessable.
    const filename = `${room.slug}-${randomUUID().slice(0, 12)}.${ext}`
    try {
      await writeFile(app.makePath('storage/subtitles', filename), bytes)
    } catch {
      return response
        .status(500)
        .json({ error: 'The subtitle file could not be saved. Please try again.' })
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

    return response.json({ filename })
  }
}
