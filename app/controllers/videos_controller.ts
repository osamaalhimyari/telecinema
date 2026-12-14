import { createReadStream, existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, extname, join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'
import app from '@adonisjs/core/services/app'
import Room from '#models/room'
import { ensureRoomTorrent } from '#services/torrent_streamer'
import { resolveYoutubeStream } from '#services/youtube_stream'
import { headersOf, refreshStream, sourceHostMatcher } from '#services/stream_rooms'
import { safeFetch } from '#services/sources/net'
import { SourceError } from '#services/sources/errors'
import { ensureHls, ensureSegment, hlsDir } from '#services/hls_transcoder'
import { helperFileFor } from '#services/video_store'
import { signedViewUrl } from '#services/storage_helpers'
import type { HttpContext } from '@adonisjs/core/http'
import { authEnforced, canSeeRoom, requestUser } from '#services/access'

/**
 * Media is private to the room's group. The app sends its Bearer token, the
 * website its session cookie. Unknown files are refused unless sign-in is not
 * enforced (legacy open mode). Membership answers are cached in `access`, so
 * the many range/segment requests of one playback cost no extra queries.
 */
async function canStream(ctx: HttpContext, room: Room | null): Promise<boolean> {
  const user = await requestUser(ctx)
  if (user?.isBlocked) return false
  if (!room) return !user && !authEnforced()
  return canSeeRoom(user, room)
}

/** True when the caller may stream through at least one of these rooms. */
async function canStreamAny(ctx: HttpContext, rooms: Room[]): Promise<boolean> {
  if (rooms.length === 0) return canStream(ctx, null)
  for (const room of rooms) {
    if (await canStream(ctx, room)) return true
  }
  return false
}

/**
 * Maps a file extension to the matching video MIME type. `.mkv`/`.avi` are
 * served for torrent rooms (the Flutter libmpv player handles them); browsers
 * may not, which is fine since torrent rooms target the app.
 */
const CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
}

/**
 * Parses a single `bytes=START-END` range against a known file size. Returns
 * the clamped, inclusive bounds, or null when the header is absent/malformed
 * (caller then sends the whole file).
 */
function parseRange(rangeHeader: string | undefined, fileSize: number): { start: number; end: number } | null {
  if (!rangeHeader) return null
  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader)
  if (!match) return null

  let start = match[1] ? Number.parseInt(match[1], 10) : 0
  let end = match[2] ? Number.parseInt(match[2], 10) : fileSize - 1
  if (Number.isNaN(start)) start = 0
  if (Number.isNaN(end) || end >= fileSize) end = fileSize - 1
  return { start, end }
}

/**
 * VideosController streams video files out of `storage/videos/` with full
 * HTTP range-request support, so the browser can seek into any part of the
 * file without downloading it from the start.
 */
export default class VideosController {
  async stream(ctx: HttpContext) {
    const { params, request, response } = ctx
    /**
     * `basename` strips any directory component, which prevents path
     * traversal (e.g. `../../config/database.ts`) via the filename param.
     */
    const filename = basename(String(params.filename))

    /**
     * In-progress download artifacts are written as dotfiles (e.g.
     * `.yt-<id>.mp4`, `.download-<id>.part`); a finished room video never is.
     * Refuse any dotfile outright so a half-written file can never be streamed,
     * even if its (unguessable) temp name were somehow known.
     */
    if (filename.startsWith('.')) {
      return response.status(404).send('Video file not found')
    }

    // Copied rooms (share links) share the file: any room the caller can see
    // that plays this file grants access.
    const owners = await Room.query().where('video_filename', filename)
    if (!(await canStreamAny(ctx, owners))) {
      return response.status(404).send('Video file not found')
    }

    // A file kept on a storage helper: send the viewer there with a short-lived
    // signed link, so the video bytes never pass through this server.
    const kept = await helperFileFor(filename)
    if (kept) {
      response.header('Cache-Control', 'no-store')
      return response.redirect(signedViewUrl(kept.helper, filename))
    }

    const filePath = app.makePath('storage/videos', filename)

    /**
     * Resolve the file size up-front. A missing file results in a 404.
     */
    let fileSize: number
    try {
      const stats = await stat(filePath)
      if (!stats.isFile()) throw new Error('Not a file')
      fileSize = stats.size
    } catch {
      return response.status(404).send('Video file not found')
    }

    const contentType = CONTENT_TYPES[extname(filename).toLowerCase()] ?? 'video/mp4'
    response.header('Content-Type', contentType)
    response.header('Accept-Ranges', 'bytes')
    /**
     * Video data never changes for a given filename, so let the browser
     * cache it aggressively.
     */
    response.header('Cache-Control', 'public, max-age=3600')

    const rangeHeader = request.header('range')

    /**
     * No Range header — send the whole file with a 200 response.
     */
    if (!rangeHeader) {
      response.status(200)
      response.header('Content-Length', String(fileSize))
      return response.stream(createReadStream(filePath))
    }

    /**
     * Parse a single-range request of the form `bytes=START-END`. Either
     * bound may be omitted ("bytes=500-" or "bytes=-1024" style requests).
     */
    const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader)
    if (!match) {
      response.status(200)
      response.header('Content-Length', String(fileSize))
      return response.stream(createReadStream(filePath))
    }

    let start = match[1] ? Number.parseInt(match[1], 10) : 0
    let end = match[2] ? Number.parseInt(match[2], 10) : fileSize - 1

    if (Number.isNaN(start)) start = 0
    if (Number.isNaN(end) || end >= fileSize) end = fileSize - 1

    /**
     * An unsatisfiable range gets a 416 response, as required by the spec.
     */
    if (start > end || start < 0 || start >= fileSize) {
      response.status(416)
      response.header('Content-Range', `bytes */${fileSize}`)
      return response.send('Requested range not satisfiable')
    }

    /**
     * 206 Partial Content — stream only the requested byte slice.
     */
    response.status(206)
    response.header('Content-Range', `bytes ${start}-${end}/${fileSize}`)
    response.header('Content-Length', String(end - start + 1))
    return response.stream(createReadStream(filePath, { start, end }))
  }

  /**
   * GET /stream/:slug — streams a `torrent` room's video straight out of the
   * BitTorrent swarm with HTTP range support, identical in shape to `stream`
   * above but sourced from a live WebTorrent file rather than disk. Pieces are
   * fetched on demand, so playback starts before the download finishes.
   */
  async streamTorrent(ctx: HttpContext) {
    const { params, request, response } = ctx
    const room = await Room.findBy('slug', String(params.slug))
    if (!room || room.roomType !== 'torrent' || !room.magnet || !(await canStream(ctx, room))) {
      return response.status(404).send('Torrent room not found')
    }

    /**
     * (Re)adds the magnet if needed and waits for metadata. A swarm with no
     * reachable peers can take a while — surface that as 503 so the player can
     * retry rather than treating it as a permanent error.
     */
    let file: Awaited<ReturnType<typeof ensureRoomTorrent>>['file']
    try {
      file = (await ensureRoomTorrent(room)).file
    } catch {
      return response.status(503).send('Torrent is not ready yet')
    }

    const fileSize = file.length
    const contentType = CONTENT_TYPES[extname(file.name).toLowerCase()] ?? 'video/mp4'
    response.header('Content-Type', contentType)
    response.header('Accept-Ranges', 'bytes')
    /** Pieces arrive progressively — never let a proxy cache a partial body. */
    response.header('Cache-Control', 'no-store')

    const range = parseRange(request.header('range'), fileSize)

    /** No (or unparseable) Range header — stream the whole file with a 200. */
    if (!range) {
      response.status(200)
      response.header('Content-Length', String(fileSize))
      return response.stream(file.createReadStream())
    }

    const { start, end } = range
    if (start > end || start < 0 || start >= fileSize) {
      response.status(416)
      response.header('Content-Range', `bytes */${fileSize}`)
      return response.send('Requested range not satisfiable')
    }

    response.status(206)
    response.header('Content-Range', `bytes ${start}-${end}/${fileSize}`)
    response.header('Content-Length', String(end - start + 1))
    return response.stream(file.createReadStream({ start, end }))
  }

  /**
   * GET /youtube/:slug — proxies a `youtube` room's stream. The room stores the
   * YouTube watch URL; we resolve it to a direct googlevideo URL (yt-dlp -g,
   * cached) and pipe the bytes through, forwarding the client's `Range` header
   * so the player can seek. googlevideo URLs are short-lived and locked to this
   * server's IP, so they are never exposed to clients — only proxied here. A
   * rejected upstream request (expired URL) triggers one re-resolve + retry.
   */
  async streamYoutube(ctx: HttpContext) {
    const { params, request, response } = ctx
    const room = await Room.findBy('slug', String(params.slug))
    if (!room || room.roomType !== 'youtube' || !room.externalUrl || !(await canStream(ctx, room))) {
      return response.status(404).send('YouTube room not found')
    }
    const watchUrl = room.externalUrl
    const range = request.header('range')

    const fetchUpstream = (direct: string, signal: AbortSignal) =>
      fetch(direct, {
        // googlevideo honours Range; forwarding it lets the player seek. A
        // browser-like UA avoids the odd format that 403s a bare client.
        headers: {
          ...(range ? { Range: range } : {}),
          'User-Agent': 'Mozilla/5.0',
        },
        signal,
      })

    // Abort the upstream fetch if the client goes away mid-stream.
    const controller = new AbortController()
    request.request.on('close', () => controller.abort())

    let direct: string
    try {
      direct = await resolveYoutubeStream(room.slug, watchUrl)
    } catch {
      return response.status(502).send('Could not resolve the YouTube stream')
    }

    let upstream: Response
    try {
      upstream = await fetchUpstream(direct, controller.signal)
      // 403/404/410 ⇒ the cached URL expired or its IP-lock rotated: re-resolve once.
      if (upstream.status === 403 || upstream.status === 404 || upstream.status === 410) {
        direct = await resolveYoutubeStream(room.slug, watchUrl, true)
        upstream = await fetchUpstream(direct, controller.signal)
      }
    } catch {
      return response.status(502).send('YouTube stream is unavailable')
    }

    if (!upstream.ok && upstream.status !== 206) {
      return response.status(502).send('YouTube stream is unavailable')
    }
    if (!upstream.body) {
      return response.status(502).send('YouTube stream returned no data')
    }

    // Relay the upstream's own status (200/206) and range headers verbatim.
    response.status(upstream.status)
    response.header('Content-Type', upstream.headers.get('content-type') ?? 'video/mp4')
    response.header('Accept-Ranges', 'bytes')
    response.header('Cache-Control', 'no-store')
    const contentLength = upstream.headers.get('content-length')
    if (contentLength) response.header('Content-Length', contentLength)
    const contentRange = upstream.headers.get('content-range')
    if (contentRange) response.header('Content-Range', contentRange)

    return response.stream(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]))
  }

  /**
   * GET /ext/:slug[?u=<base64url>] — the relay for `stream` rooms whose link
   * the viewer can't open (it needs headers, or is bound to the server's IP).
   * mp4: piped with `Range`. hls: the playlist's urls are rewritten to come
   * back through here (`?u=`), and segments are piped. Only hosts the room's
   * source script may reach. A refused main link (expired) is refreshed once.
   * Direct (non-relayed) stream rooms never use this route.
   */
  async streamExt(ctx: HttpContext) {
    const { params, request, response } = ctx
    const room = await Room.findBy('slug', String(params.slug))
    if (!room || room.roomType !== 'stream' || !room.streamRelay || !room.externalUrl || !(await canStream(ctx, room))) {
      return response.status(404).send('Stream room not found')
    }
    const allowed = room.streamSource
      ? await sourceHostMatcher(room.streamSource)
      : (h: string) => h === new URL(room.externalUrl!).hostname
    const rawU = request.input('u')
    let target = room.externalUrl
    if (typeof rawU === 'string' && rawU) {
      try {
        target = Buffer.from(rawU, 'base64url').toString('utf8')
      } catch {
        return response.status(400).send('Bad link')
      }
    }
    const isMain = target === room.externalUrl
    const range = request.header('range')
    const controller = new AbortController()
    request.request.on('close', () => controller.abort())
    const open = (url: string) => safeFetch(url, { ...headersOf(room), ...(range ? { Range: range } : {}) }, allowed, controller.signal)

    let got: Awaited<ReturnType<typeof safeFetch>>
    try {
      got = await open(target)
      if (isMain && [401, 403, 404, 410].includes(got.res.status) && (await refreshStream(room).catch(() => false))) {
        await got.res.body?.cancel().catch(() => {})
        target = room.externalUrl!
        got = await open(target)
      }
    } catch (e) {
      const status = e instanceof SourceError && e.key === 'source_blocked_host' ? 403 : 502
      return response.status(status).send('Stream is unavailable')
    }
    const { res, url: finalUrl } = got
    if (!res.ok && res.status !== 206) {
      await res.body?.cancel().catch(() => {})
      return response.status(502).send('Stream is unavailable')
    }
    const type = res.headers.get('content-type') ?? ''
    const isPlaylist = /mpegurl/i.test(type) || /\.m3u8(?:$|[?#])/i.test(new URL(finalUrl).pathname)

    if (isPlaylist) {
      const text = await res.text()
      if (text.length > 5 * 1024 * 1024) return response.status(502).send('Playlist too large')
      const base = `/ext/${encodeURIComponent(room.slug)}?u=`
      const wrap = (u: string) => base + Buffer.from(new URL(u, finalUrl).toString()).toString('base64url')
      const out = text
        .split(/\r?\n/)
        .map((line) => {
          const t = line.trim()
          if (!t) return line
          if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_m, u) => `URI="${wrap(u)}"`)
          return wrap(t)
        })
        .join('\n')
      response.header('Content-Type', 'application/vnd.apple.mpegurl')
      response.header('Cache-Control', 'no-store')
      return response.send(out)
    }

    if (!res.body) return response.status(502).send('Stream returned no data')
    response.status(res.status)
    response.header('Content-Type', type || 'video/mp4')
    response.header('Accept-Ranges', 'bytes')
    response.header('Cache-Control', 'no-store')
    const len = res.headers.get('content-length')
    if (len) response.header('Content-Length', len)
    const cr = res.headers.get('content-range')
    if (cr) response.header('Content-Range', cr)
    return response.stream(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]))
  }

  /**
   * GET /hls/:slug/* — adaptive multi-quality HLS for on-disk file rooms
   * (upload/download). The app opens `.../master.m3u8` and media_kit/libmpv
   * adapts across the bitrate ladder automatically (or the app can open a
   * single variant playlist to pin a quality). Additive: the progressive
   * /video/:filename route is untouched, so older app builds keep working.
   *
   * The first request for `master.m3u8` kicks off (or reuses) the transcode;
   * segments are served as ffmpeg writes them, and the whole set is cached on
   * disk under storage/hls/<slug>/ for later viewers.
   */
  async streamHls(ctx: HttpContext) {
    const { params, response } = ctx
    // HLS is disabled: the on-demand ffmpeg transcode kept getting killed by the
    // host, so the server no longer serves adaptive HLS. Return 404 here BEFORE
    // any transcode runs — clients play the progressive `/video/:filename` file
    // instead. The transcoder + the rest of this method are kept intact; set
    // HLS_ENABLED=true in the environment to bring HLS back.
    if (process.env.HLS_ENABLED !== 'true') {
      return response.status(404).send('HLS is disabled')
    }

    const slug = String(params.slug)
    const wildcard = (params as Record<string, unknown>)['*']
    const sub = Array.isArray(wildcard) ? wildcard.join('/') : String(wildcard ?? '')
    const rel = sub || 'master.m3u8'

    const room = await Room.findBy('slug', slug)
    if (!room || !(await canStream(ctx, room))) return response.status(404).send('Room not found')

    // HLS is only meaningful for rooms backed by a file on disk. torrent/
    // youtube/external/tv carry no videoFilename, so this naturally excludes
    // them (and they keep their own streaming routes).
    if (!room.videoFilename || (await helperFileFor(room.videoFilename))) {
      return response.status(404).send('HLS not available for this room')
    }

    const dir = hlsDir(slug)
    // Contain the requested path within the room's HLS directory (no traversal).
    const target = join(dir, normalize(rel))
    if (target !== dir && !target.startsWith(dir + sep)) {
      return response.status(403).send('Forbidden')
    }

    // Any request first ensures the VOD playlists exist (cheap once cached). A
    // segment request then transcodes just that segment's time window on demand
    // (this is what keeps seeking fast — see hls_transcoder). Playlists are
    // static VOD with a known duration + ENDLIST, so the player gets a correct
    // seek bar and can jump anywhere / switch quality without restarting.
    const inputPath = app.makePath('storage/videos', basename(room.videoFilename))
    try {
      await ensureHls(slug, inputPath)
      const segMatch = rel.replace(/\\/g, '/').match(/^v(\d+)\/seg_(\d+)\.ts$/)
      if (segMatch) {
        await ensureSegment(slug, inputPath, Number(segMatch[1]), Number(segMatch[2]))
      }
    } catch (err) {
      // The encode queue is full (another room/segment is encoding). Ask the
      // client to retry shortly rather than reporting a hard failure.
      if ((err as { code?: string })?.code === 'HLS_BUSY') {
        response.header('Retry-After', '15')
        return response.status(503).send('Transcoder busy, retry shortly')
      }
      return response.status(500).send('HLS transcode failed')
    }

    // A just-referenced segment/playlist may be a beat from being flushed to
    // disk — wait briefly rather than 404 a file that is about to exist.
    for (let i = 0; i < 30 && !existsSync(target); i++) {
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!existsSync(target)) return response.status(404).send('Not found')

    const ext = extname(target).toLowerCase()
    if (ext === '.m3u8') response.header('Content-Type', 'application/vnd.apple.mpegurl')
    else if (ext === '.ts') response.header('Content-Type', 'video/mp2t')
    // Playlists mutate while transcoding; segments are immutable once written.
    response.header('Cache-Control', ext === '.m3u8' ? 'no-cache' : 'public, max-age=3600')

    return response.stream(createReadStream(target))
  }
}
