/*
|--------------------------------------------------------------------------
| Video downloader — server-side "create a room from a link"
|--------------------------------------------------------------------------
|
| Instead of uploading a video, a visitor can paste a direct link to one.
| The server fetches that file into `storage/videos/` itself, and only once
| the bytes are safely on disk is the room row created.
|
| A download runs detached from the HTTP request that started it: the request
| returns a `jobId` straight away, and the browser then polls `getJob` for the
| live byte count. Job state lives in this in-memory map — good enough for a
| single-process app, and it disappears (along with any half-written file) if
| the server restarts mid-download.
|
*/

import { videoExtensionsSync, videoSizeLimitBytes } from '#services/upload_limits'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, unlink } from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { extname } from 'node:path'
import http from 'node:http'
import https from 'node:https'
import type { IncomingMessage } from 'node:http'
import app from '@adonisjs/core/services/app'
import hash from '@adonisjs/core/services/hash'
import Room from '#models/room'
import HelperFile from '#models/helper_file'
import type StorageHelper from '#models/storage_helper'
import {
  HelperError,
  helperErrorMessage,
  helperRequest,
  helpersAvailable,
  pickHelper,
  refreshHelper,
} from '#services/storage_helpers'

/**
 * Container extensions a downloaded video may end up with — kept in step with
 * `VIDEO_EXTENSIONS` in RoomsController so uploads and links behave alike.
 */
const videoExts = () => videoExtensionsSync()

/**
 * Hard ceiling on a downloaded file, matching `MAX_VIDEO_SIZE` in
 * RoomsController. Enforced both from the `Content-Length` header and again
 * from the running byte count, since a server may omit or understate it.
 */
const maxVideoBytes = () => videoSizeLimitBytes()

/**
 * Maps a response `Content-Type` to a file extension, used when the URL
 * itself carries no recognizable one.
 */
const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
}

/**
 * Finished jobs linger this long so the browser's final poll can still read
 * the outcome, then evict themselves.
 */
const JOB_TTL_MS = 5 * 60 * 1000

/**
 * Lifecycle of a single download. `downloading` is the only non-terminal
 * state; both `done` and `error` are final.
 */
export type DownloadStatus = 'downloading' | 'done' | 'error'

/**
 * The observable state of one download job. The browser reads this — never
 * the file itself — to drive its progress bar.
 */
export interface DownloadJob {
  /** Group the finished room goes into, and who created it. */
  groupId: number | null
  createdBy: number | null
  status: DownloadStatus
  /** 0–100 once the total size is known; null while it is not (chunked responses). */
  percent: number | null
  bytesDownloaded: number
  /** Total size from `Content-Length`, or null when the server did not send it. */
  totalBytes: number | null
  /** Human-readable failure reason, set only when `status` is `error`. */
  error: string | null
  /** Room URL to redirect the creator to, set only when `status` is `done`. */
  redirectTo: string | null
  /** Id of the created room, so the poll endpoint can unlock it in session. */
  roomId: number | null
  roomHasPassword: boolean
  /** `Date.now()` of the last change — used to time out the job's eviction. */
  updatedAt: number
  /**
   * The device that started this job (from the `x-device-id` header), so the
   * mobile client can list *its* operations after a reconnect — when the socket
   * token it had is long gone but the persisted device id is the same.
   */
  deviceId: string | null
  /** Room name being created — shown in the client's operations panel. */
  name: string
  /** `Date.now()` the job started, so the panel can order newest-first. */
  createdAt: number
  /** Aborts the in-flight fetch when the user cancels the operation. */
  controller: AbortController
  /**
   * Replaces the default "create a room" step once the file is on disk (used
   * to add an episode to an existing room). Must move `tmpPath` away itself.
   */
  finish?: DownloadFinisher
  /** Set by an episode download when done. */
  episodeId?: number | null
  /** Where the file goes: this server's disk (default) or a storage helper. */
  storage: DownloadStorage
}

/** Where a downloaded room video is kept. */
export type DownloadStorage = 'server' | 'helper'

/**
 * A finished download, before it gets its final name. A local file is still a
 * temporary file; a helper file is already stored on the helper.
 */
export interface DownloadedFile {
  ext: string
  /**
   * Gives the file its final name and returns the name the room must use. A
   * local file is renamed to [preferredName] in storage/videos; a helper file
   * keeps the helper's own name (recorded in `helper_files`).
   */
  place(preferredName: string): Promise<string>
  /** Throws the download away (temporary file or helper file). */
  discard(): Promise<void>
}

/** Custom completion step: receives the finished download. */
export type DownloadFinisher = (
  file: DownloadedFile
) => Promise<{ redirectTo: string; roomId: number; roomHasPassword: boolean; episodeId?: number }>

/** The transfer kind reported to the client's operations panel. */
export const DOWNLOAD_KIND = 'download'

/** A job's public shape for the operations list, with its id and kind. */
export interface OperationView {
  id: string
  kind: string
  name: string
  status: DownloadStatus
  percent: number | null
  bytesDownloaded: number
  totalBytes: number | null
  error: string | null
  slug: string | null
  createdAt: number
}

/**
 * Every known download job, keyed by an opaque id handed to the browser.
 */
const jobs = new Map<string, DownloadJob>()

/**
 * Returns a job's current state, or `undefined` once it has been evicted.
 */
export function getJob(jobId: string): DownloadJob | undefined {
  return jobs.get(jobId)
}

/** Maps a stored job to the public operations-list view. */
function toOperationView(jobId: string, job: DownloadJob): OperationView {
  const slug =
    job.status === 'done' && job.redirectTo ? job.redirectTo.replace('/room/', '') : null
  return {
    id: jobId,
    kind: DOWNLOAD_KIND,
    name: job.name,
    status: job.status,
    percent: job.percent,
    bytesDownloaded: job.bytesDownloaded,
    totalBytes: job.totalBytes,
    error: job.error,
    slug,
    createdAt: job.createdAt,
  }
}

/**
 * Every URL-download job for [deviceId] (newest first). A null/empty device id
 * matches nothing — the client must identify itself to see its operations.
 */
export function listDownloadJobs(deviceId: string | null): OperationView[] {
  if (!deviceId) return []
  const out: OperationView[] = []
  for (const [id, job] of jobs) {
    if (job.deviceId === deviceId) out.push(toOperationView(id, job))
  }
  return out
}

/**
 * Cancels a still-running URL download owned by [deviceId]: aborts the fetch
 * (its catch then deletes the partial file and marks the job). Returns true
 * when a matching, cancelable job was found.
 */
export function cancelDownloadJob(jobId: string, deviceId: string | null): boolean {
  const job = jobs.get(jobId)
  if (!job || (deviceId && job.deviceId !== deviceId)) return false
  if (job.status !== 'downloading') return false
  job.error = 'operation_canceled'
  job.controller.abort()
  return true
}

/**
 * Builds a URL-safe slug from a free-text room name. A deliberate twin of the
 * helper in RoomsController: a trivial pure function is clearer duplicated
 * here than shared through a controller import.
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
 * Parses a user-supplied link, rejecting anything that is not a well-formed
 * http(s) URL. Runs synchronously so an obviously bad link fails the request
 * outright instead of through a polled job.
 */
function parseHttpUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('That does not look like a valid link.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https links can be downloaded.')
  }
  return url
}

/**
 * True for addresses the server must never be tricked into fetching —
 * loopback, link-local, and the private IPv4/IPv6 ranges. This blocks the
 * obvious SSRF: a link aimed at the server's own network.
 */
function isPrivateIp(ip: string): boolean {
  let addr = ip.toLowerCase()

  /** IPv4-mapped IPv6 (`::ffff:127.0.0.1`) is judged by its IPv4 part. */
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr)
  if (mapped) addr = mapped[1]

  if (isIP(addr) === 4) {
    const [a, b] = addr.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }

  return (
    addr === '::1' ||
    addr === '::' ||
    addr.startsWith('fe80:') ||
    addr.startsWith('fc') ||
    addr.startsWith('fd')
  )
}

/**
 * Resolves the URL's host and refuses the download if it points anywhere
 * private. DNS names are looked up so a public name cannot alias a private
 * address.
 */
async function assertPublicHost(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, '')

  let addresses: string[]
  if (isIP(host)) {
    addresses = [host]
  } else {
    try {
      addresses = (await lookup(host, { all: true })).map((entry) => entry.address)
    } catch {
      throw new Error('The host in that link could not be found.')
    }
  }

  if (addresses.length === 0 || addresses.some(isPrivateIp)) {
    throw new Error('That link points to a private or unreachable address.')
  }
}

/** Most hops a download link may bounce through before we give up. */
const MAX_REDIRECTS = 5

/**
 * File hosts that refuse a request carrying no `Referer`, and the value they
 * expect.
 *
 * The direct links the topcinema resolver returns sit on a CDN that answers 403
 * to both a missing Referer *and* one naming the catalogue site — it wants the
 * file host's own page, the way a browser arriving from the player sends it.
 * Such a link is unusable for a `download` room without the header, and the
 * requirement belongs to the host rather than to any one caller, so it is
 * applied here instead of being threaded through the room API and the app.
 */
const REFERER_BY_HOST: { pattern: RegExp; referer: string }[] = [
  { pattern: /(?:^|\.)(?:cdn-video\.xyz|vidtube\.one)$/i, referer: 'https://vidtube.one/' },
]

function refererFor(url: URL): string | undefined {
  return REFERER_BY_HOST.find((entry) => entry.pattern.test(url.hostname))?.referer
}

/**
 * Opens a download stream, following redirects **ourselves** and re-running the
 * private-host check on every hop. This is the crux of the SSRF defense: the
 * global `fetch`'s `redirect: 'follow'` would chase a 3xx to an internal address
 * (cloud metadata, localhost, a LAN service) *after* the initial host check
 * passed, so the only safe option is manual following with a check per hop.
 * (`fetch` with `redirect: 'manual'` returns an opaque response whose `Location`
 * can't be read, so it can't be used here — hence `node:http(s)`.)
 *
 * Returns the response stream plus the headers the caller needs. Honors [signal]
 * so a user cancel aborts the in-flight request.
 */
async function openVideoStream(
  initialUrl: URL,
  signal: AbortSignal
): Promise<{
  stream: IncomingMessage
  contentType: string | null
  contentLength: number | null
  finalUrl: URL
}> {
  let url = initialUrl

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // Re-validate the host on every hop — never connect anywhere private.
    await assertPublicHost(url)

    const referer = refererFor(url)
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const lib = url.protocol === 'https:' ? https : http
      const req = lib.get(
        url,
        {
          headers: {
            'user-agent': 'WatchParty/1.0 (+room video downloader)',
            ...(referer ? { referer } : {}),
          },
          signal,
        },
        resolve
      )
      req.on('error', reject)
    })

    const status = res.statusCode ?? 0

    // A redirect: drain this response, validate + re-loop on the new location.
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume() // discard the body so the socket frees up
      const next = parseHttpUrl(new URL(res.headers.location, url).toString())
      url = next
      continue
    }

    if (status < 200 || status >= 300) {
      res.resume()
      throw new Error(`The link could not be reached (HTTP ${status}).`)
    }

    const len = Number.parseInt(res.headers['content-length'] ?? '', 10)
    return {
      stream: res,
      contentType: res.headers['content-type'] ?? null,
      contentLength: Number.isFinite(len) ? len : null,
      finalUrl: url,
    }
  }

  throw new Error('That link redirects too many times.')
}

/**
 * Picks the saved file's extension: the URL's own extension when it is a
 * known video container, otherwise the response `Content-Type`. Returns an
 * empty string when neither names a video, so the caller can reject the link.
 */
function resolveExtension(url: URL, contentType: string | null): string {
  const urlExt = extname(url.pathname).replace(/^\./, '').toLowerCase()
  if (videoExts().includes(urlExt)) return urlExt

  const type = (contentType ?? '').split(';')[0].trim().toLowerCase()
  if (CONTENT_TYPE_EXTENSIONS[type]) return CONTENT_TYPE_EXTENSIONS[type]
  if (type.startsWith('video/')) return 'mp4'

  return ''
}

/**
 * Inserts the room row once its video file is on disk. The temp file is
 * renamed to a slug-based name — a same-directory rename, so it is atomic and
 * the half-written `.part` file is never reachable through `/video/:filename`.
 */
async function createRoom(
  name: string,
  password: string | null,
  reactions: string | null,
  category: string | null,
  imdbId: string | null,
  thumbnail: string | null,
  file: DownloadedFile,
  owner: { groupId: number | null; createdBy: number | null }
): Promise<Room> {
  const base = slugify(name) || 'room'
  let slug = base
  while (await Room.findBy('slug', slug)) {
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`
  }

  const videoFilename = await file.place(`${slug}.${file.ext}`)

  return Room.create({
    name,
    slug,
    videoFilename,
    // A real poster if one was passed; otherwise the model assigns a random
    // placeholder via its beforeCreate hook.
    thumbnailFilename: thumbnail ?? '',
    roomType: 'download',
    externalUrl: null,
    isUserCreated: true,
    groupId: owner.groupId,
    createdBy: owner.createdBy,
    passwordHash: password ? await hash.make(password) : null,
    reactions: reactions ?? null,
    category: category ?? null,
    imdbId: imdbId ?? null,
  })
}

/**
 * Removes a finished job from memory after a grace period long enough for the
 * browser to read its final state. `unref` keeps the timer from holding the
 * process open.
 */
function scheduleEviction(jobId: string): void {
  setTimeout(() => jobs.delete(jobId), JOB_TTL_MS).unref()
}

/**
 * Runs one download to completion: fetch the URL, stream it to a temp file
 * while updating the job's byte count, then create the room. Every failure
 * path deletes the partial file and records the reason on the job — it never
 * throws, since nothing awaits it.
 */
async function runDownload(
  jobId: string,
  url: URL,
  name: string,
  password: string | null,
  reactions: string | null,
  category: string | null,
  imdbId: string | null,
  thumbnail: string | null
): Promise<void> {
  const job = jobs.get(jobId)
  if (!job) return

  const tmpPath = app.makePath('storage/videos', `.download-${jobId}.part`)

  try {
    await mkdir(app.makePath('storage/videos'), { recursive: true })

    // Follows redirects with a private-host check on every hop (SSRF-safe).
    const { stream, contentType, contentLength, finalUrl } = await openVideoStream(
      url,
      job.controller.signal
    )

    const ext = resolveExtension(finalUrl, contentType)
    if (!ext) {
      stream.resume() // drain so the socket is released before we bail
      throw new Error('That link does not point to a supported video file.')
    }

    if (contentLength != null) {
      if (contentLength > maxVideoBytes()) {
        stream.resume()
        throw new Error('That video is larger than the 15 GB limit.')
      }
      job.totalBytes = contentLength
    }

    /**
     * A pass-through that tallies bytes for the progress bar and trips the
     * size limit the moment it is crossed, even when no `Content-Length` was
     * advertised.
     */
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        job.bytesDownloaded += chunk.length
        if (job.bytesDownloaded > maxVideoBytes()) {
          callback(new Error('That video is larger than the 15 GB limit.'))
          return
        }
        job.percent = job.totalBytes
          ? Math.min(99, Math.floor((job.bytesDownloaded / job.totalBytes) * 100))
          : null
        job.updatedAt = Date.now()
        callback(null, chunk)
      },
    })

    await pipeline(stream, counter, createWriteStream(tmpPath))

    const file = localFile(tmpPath, ext)
    await completeJob(job, file, name, password, reactions, category, imdbId, thumbnail)
  } catch (error) {
    await unlink(tmpPath).catch(() => {})
    failJob(job, error)
  }

  scheduleEviction(jobId)
}

/** A finished local download still sitting in its temporary file. */
function localFile(tmpPath: string, ext: string): DownloadedFile {
  return {
    ext,
    async place(preferredName: string) {
      await rename(tmpPath, app.makePath('storage/videos', preferredName))
      return preferredName
    },
    async discard() {
      await unlink(tmpPath).catch(() => {})
    },
  }
}

/** Records a failed job (a user cancel keeps the stable key the client translates). */
function failJob(job: DownloadJob, error: unknown): void {
  job.status = 'error'
  if (job.controller.signal.aborted) {
    job.error = 'operation_canceled'
  } else {
    job.error = error instanceof Error ? error.message : 'The video could not be downloaded.'
  }
  job.updatedAt = Date.now()
}

/** The bytes are stored: create the room, or hand the file to the job's own finisher. */
async function completeJob(
  job: DownloadJob,
  file: DownloadedFile,
  name: string,
  password: string | null,
  reactions: string | null,
  category: string | null,
  imdbId: string | null,
  thumbnail: string | null
): Promise<void> {
  if (job.finish) {
    /* Episode download: attach the file to the existing room instead. */
    const result = await job.finish(file)
    job.status = 'done'
    job.percent = 100
    job.redirectTo = result.redirectTo
    job.roomId = result.roomId
    job.roomHasPassword = result.roomHasPassword
    job.episodeId = result.episodeId ?? null
    job.updatedAt = Date.now()
    return
  }

  /** The bytes are stored — only now does the room come into existence. */
  let room: Room
  try {
    room = await createRoom(name, password, reactions, category, imdbId, thumbnail, file, {
      groupId: job.groupId,
      createdBy: job.createdBy,
    })
  } catch (error) {
    await file.discard()
    throw error
  }

  job.status = 'done'
  job.percent = 100
  job.redirectTo = `/room/${room.slug}`
  job.roomId = room.id
  job.roomHasPassword = room.hasPassword
  job.updatedAt = Date.now()
}

/**
 * Picks where a download goes, by itself: a switched-on storage helper with
 * free space when there is one, otherwise this server's disk. When the helper
 * cannot fetch the link (some file hosts only answer the server that found the
 * link), the download is retried here.
 */
async function runAutoDownload(
  jobId: string,
  url: URL,
  name: string,
  password: string | null,
  reactions: string | null,
  category: string | null,
  imdbId: string | null,
  thumbnail: string | null
): Promise<void> {
  const job = jobs.get(jobId)
  if (!job) return
  let helper: StorageHelper | null = null
  try {
    if (await helpersAvailable()) helper = await pickHelper()
  } catch {
    helper = null // full or unreachable: keep the download working on this server
  }
  if (!helper) return runDownload(jobId, url, name, password, reactions, category, imdbId, thumbnail)

  job.storage = 'helper'
  const outcome = await runHelperDownload(jobId, helper, url, name, password, reactions, category, imdbId, thumbnail)
  if (outcome === 'link_failed' && !job.controller.signal.aborted) {
    job.storage = 'server'
    job.status = 'downloading'
    job.error = null
    job.bytesDownloaded = 0
    job.totalBytes = null
    job.percent = null
    return runDownload(jobId, url, name, password, reactions, category, imdbId, thumbnail)
  }
  scheduleEviction(jobId)
}

/** How often a helper download's progress is read. */
const HELPER_POLL_MS = 1000

/**
 * Runs one download on a storage helper: the helper fetches the link itself,
 * so neither the bytes nor the disk space touch this server. Its progress is
 * copied into [job], so clients poll exactly as for a local download.
 */
async function runHelperDownload(
  jobId: string,
  helper: StorageHelper,
  url: URL,
  name: string,
  password: string | null,
  reactions: string | null,
  category: string | null,
  imdbId: string | null,
  thumbnail: string | null
): Promise<'done' | 'failed' | 'link_failed'> {
  const job = jobs.get(jobId)
  if (!job) return 'failed'
  let started = false
  try {
    const referer = refererFor(url)
    await helperRequest(helper, 'POST', '/jobs', {
      id: jobId,
      url: url.toString(),
      maxBytes: maxVideoBytes(),
      extensions: videoExts(),
      headers: referer ? { referer } : {},
    })
    started = true

    let state: { status: string; bytes: number; total: number | null; error: string | null; file: { name: string; size: number } | null }
    let misses = 0
    for (;;) {
      await new Promise((r) => setTimeout(r, HELPER_POLL_MS))
      if (job.controller.signal.aborted) throw new Error('operation_canceled')
      try {
        state = await helperRequest(helper, 'GET', `/jobs/${jobId}`)
        misses = 0
      } catch (error) {
        // A short network hiccup must not lose a long download.
        if (++misses >= 30) throw error
        continue
      }
      job.bytesDownloaded = state.bytes
      job.totalBytes = state.total
      job.percent = state.total ? Math.min(99, Math.floor((state.bytes / state.total) * 100)) : null
      job.updatedAt = Date.now()
      if (state.status !== 'downloading') break
    }
    if (state.status !== 'done' || !state.file) {
      throw new HelperError(state.error ?? 'download_failed')
    }

    const stored = state.file
    const owner = helper
    const file: DownloadedFile = {
      ext: extname(stored.name).slice(1),
      async place() {
        await HelperFile.create({ filename: stored.name, helperId: owner.id, size: stored.size })
        return stored.name
      },
      async discard() {
        await HelperFile.query().where('filename', stored.name).delete().catch(() => {})
        await helperRequest(owner, 'DELETE', `/files/${encodeURIComponent(stored.name)}`).catch(() => {})
      },
    }
    await completeJob(job, file, name, password, reactions, category, imdbId, thumbnail)
    refreshHelper(owner).catch(() => {})
    return 'done'
  } catch (error) {
    if (started) {
      await helperRequest(helper, 'DELETE', `/jobs/${jobId}`).catch(() => {})
    }
    // The helper could not fetch the link itself: let this server try it.
    if (error instanceof HelperError && /^link_http_|^link_host_not_found$/.test(error.message)) {
      return 'link_failed'
    }
    if (error instanceof HelperError) {
      failJob(job, new Error(helperErrorMessage(error.message)))
    } else {
      failJob(job, error)
    }
    return 'failed'
  }
}

/**
 * Starts downloading `url` into a new room video and returns the id the
 * browser polls for progress. Throws synchronously for a malformed link so
 * the caller can answer the request with an immediate error; every later
 * failure surfaces through the job instead.
 */
export function startUrlDownload(opts: {
  name: string
  password: string | null
  url: string
  reactions?: string | null
  category?: string | null
  imdbId?: string | null
  thumbnail?: string | null
  deviceId?: string | null
  groupId?: number | null
  createdBy?: number | null
  /** Optional: attach the file somewhere else instead of creating a room. */
  finish?: DownloadFinisher
  /**
   * Where the file goes. Default `auto`: a switched-on storage helper with
   * room for it, otherwise this server's disk.
   */
  storage?: DownloadStorage | 'auto'
}): string {
  const url = parseHttpUrl(opts.url)
  const jobId = randomUUID()

  jobs.set(jobId, {
    status: 'downloading',
    percent: null,
    bytesDownloaded: 0,
    totalBytes: null,
    error: null,
    redirectTo: null,
    roomId: null,
    roomHasPassword: false,
    updatedAt: Date.now(),
    deviceId: opts.deviceId ?? null,
    groupId: opts.groupId ?? null,
    createdBy: opts.createdBy ?? null,
    name: opts.name,
    createdAt: Date.now(),
    controller: new AbortController(),
    finish: opts.finish,
    episodeId: null,
    storage: 'server',
  })

  /** Detached on purpose: progress is observed via `getJob`, never awaited. */
  void (opts.storage === 'server' ? runDownload : runAutoDownload)(
    jobId,
    url,
    opts.name,
    opts.password,
    opts.reactions ?? null,
    opts.category ?? null,
    opts.imdbId ?? null,
    opts.thumbnail ?? null
  )

  return jobId
}
