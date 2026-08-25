import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import SoundMeme from '#models/sound_meme'
import { getMemeLibrary, invalidateMemeLibrary } from '#services/meme_library'
import { io } from '#start/socket'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Hard size ceiling. These are 1–2 second clips — a mono AAC one weighs tens of
 * kilobytes — so this is a generous guard against someone posting a whole song,
 * not a target. The client also refuses anything over [MAX_DURATION_MS].
 */
const MAX_MEME_SIZE = '1mb'

/** Audio containers the recorder and the file picker can produce. */
const MEME_EXTENSIONS = ['m4a', 'aac', 'mp4', 'mp3', 'ogg', 'oga', 'opus', 'webm', 'wav', '3gp', 'caf']

/** Longest clip accepted, in milliseconds. The board is for stabs, not songs. */
const MAX_DURATION_MS = 6000

/** Where clips live. Outside `public/` so the download route owns the headers. */
const MEME_DIR = 'storage/memes'

/** SHA-256 of a file's bytes, streamed so a big upload never lands in memory. */
async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(path)
  for await (const chunk of stream) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Trims a user-supplied meme name to something displayable. */
function cleanName(value: unknown, fallback: string): string {
  const text = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
  return text.length ? text.slice(0, 40) : fallback
}

/**
 * The shared soundboard API consumed by the Flutter client. Stateless and under
 * `/api/*`, so it is exempt from CSRF (see `config/shield.ts`).
 *
 * There is no delete route on purpose: the library is shared by everyone with no
 * accounts, so removing a clip is an admin-panel action. Clients can clear their
 * *local* cache freely and re-download on the next press.
 */
export default class MemesApiController {
  /**
   * GET /api/memes?revision=<hash>
   *
   * The whole library. The client caches it and replays its `revision`; when
   * nothing has changed this answers `{ changed: false }` and skips the list.
   */
  async index({ request, response }: HttpContext) {
    const library = await getMemeLibrary()
    const known = String(request.input('revision', '') || '')

    response.header('Cache-Control', 'no-cache')

    if (known && known === library.revision) {
      return response.json({
        success: true,
        data: { changed: false, revision: library.revision },
      })
    }

    return response.json({
      success: true,
      data: { changed: true, revision: library.revision, memes: library.memes },
    })
  }

  /**
   * POST /api/memes — multipart upload of one clip.
   *
   * The file is hashed *before* being stored, so re-uploading a sound someone
   * already added returns the existing row rather than duplicating the audio.
   * On a genuinely new clip every connected client is told to refresh, which is
   * what makes an upload show up on everyone's board without a room round-trip.
   */
  async store({ request, response }: HttpContext) {
    const clip = request.file('meme', { size: MAX_MEME_SIZE, extnames: MEME_EXTENSIONS })
    if (!clip) return response.status(400).json({ success: false, message: 'no_meme_file' })
    if (!clip.isValid) {
      return response
        .status(400)
        .json({ success: false, message: clip.errors[0]?.message ?? 'meme_rejected' })
    }
    if (!clip.tmpPath) {
      return response.status(400).json({ success: false, message: 'upload_failed' })
    }

    const durationRaw = Number(request.input('durationMs'))
    const durationMs = Number.isFinite(durationRaw) ? Math.round(durationRaw) : 0
    if (durationMs <= 0 || durationMs > MAX_DURATION_MS) {
      return response.status(422).json({ success: false, message: 'meme_too_long' })
    }

    let checksum: string
    try {
      checksum = await hashFile(clip.tmpPath)
    } catch {
      return response.status(500).json({ success: false, message: 'meme_save_failed' })
    }

    // Same bytes already in the library — hand back what's there. Idempotent, so
    // a retried upload after a flaky connection cannot create a duplicate.
    const existing = await SoundMeme.query().where('checksum', checksum).first()
    if (existing) {
      return response.json({ success: true, data: { meme: this.serialize(existing), reused: true } })
    }

    const ext = (clip.extname || 'm4a').toLowerCase()
    const filename = `${checksum.slice(0, 32)}.${ext}`
    try {
      await mkdir(app.makePath(MEME_DIR), { recursive: true })
      await clip.move(app.makePath(MEME_DIR), { name: filename, overwrite: true })
    } catch {
      return response.status(500).json({ success: false, message: 'meme_save_failed' })
    }

    const meme = await SoundMeme.create({
      name: cleanName(request.input('name'), 'Meme'),
      filename,
      mime: clip.headers?.['content-type'] ?? `audio/${ext}`,
      fileSize: clip.size,
      durationMs,
      checksum,
      createdBy: request.header('x-device-id') ?? null,
      createdByName: cleanName(request.input('uploaderName'), '') || null,
    })

    invalidateMemeLibrary()
    // Global (not room-scoped): the library is shared, so every connected client
    // should pick the new clip up, not just whoever happens to be in this room.
    io?.emit('meme_added', { id: meme.id, name: meme.name })

    return response.json({ success: true, data: { meme: this.serialize(meme), reused: false } })
  }

  /**
   * GET /api/memes/:id/download — the raw audio.
   *
   * The stored filename is derived from the content hash, so a given URL can
   * never change what it returns. That makes it safe to cache for a year and to
   * answer a matching `If-None-Match` with a 304.
   */
  async download({ params, request, response }: HttpContext) {
    const meme = await SoundMeme.find(params.id)
    if (!meme) return response.status(404).json({ success: false, message: 'meme_not_found' })

    const filePath = app.makePath(MEME_DIR, meme.filename)
    let fileSize: number
    try {
      const stats = await stat(filePath)
      if (!stats.isFile()) throw new Error('not a file')
      fileSize = stats.size
    } catch {
      return response.status(404).json({ success: false, message: 'file_missing' })
    }

    const etag = `"${meme.checksum}"`
    response.header('Cache-Control', 'public, max-age=31536000, immutable')
    response.header('ETag', etag)

    if (request.header('if-none-match') === etag) {
      return response.status(304).send('')
    }

    response.header('Content-Type', meme.mime || 'audio/mp4')
    response.header('Content-Length', String(fileSize))
    return response.stream(createReadStream(filePath))
  }

  /** The client-facing shape of one clip (mirrors `#services/meme_library`). */
  private serialize(meme: SoundMeme) {
    return {
      id: meme.id,
      name: meme.name,
      durationMs: meme.durationMs,
      fileSize: meme.fileSize,
      checksum: meme.checksum,
      filename: meme.filename,
      downloadPath: `/api/memes/${meme.id}/download`,
    }
  }
}
