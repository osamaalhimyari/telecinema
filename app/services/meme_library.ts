import { createHash } from 'node:crypto'
import SoundMeme from '#models/sound_meme'

/** One clip as the client sees it. */
export interface LibraryMeme {
  id: number
  name: string
  durationMs: number
  fileSize: number
  checksum: string
  /** Content-addressed name; the client reuses it (and its extension) on disk. */
  filename: string
  /** Relative — the client joins it onto whatever server origin it is set to. */
  downloadPath: string
}

/**
 * The payload `GET /api/memes` returns. `revision` is a content hash the client
 * replays on its next call, so an unchanged library answers with a few bytes
 * instead of the whole list.
 */
export interface MemeLibrary {
  revision: string
  memes: LibraryMeme[]
}

/**
 * In-process cache of the built payload, with the same bounded TTL as the emoji
 * catalogue: [invalidateMemeLibrary] only clears *this* process's copy, so the
 * TTL keeps a multi-worker deployment from serving a stale list indefinitely.
 */
let cached: MemeLibrary | null = null
let cachedAt = 0
const CACHE_TTL_MS = 60_000

/** Drops the memoized payload so the next read rebuilds it from the database. */
export function invalidateMemeLibrary(): void {
  cached = null
  cachedAt = 0
}

/** Builds (or returns the cached) library, newest clip first. */
export async function getMemeLibrary(): Promise<MemeLibrary> {
  if (cached && Date.now() - cachedAt < CACHE_TTL_MS) return cached

  const rows = await SoundMeme.query().orderBy('created_at', 'desc').orderBy('id', 'desc')

  const memes: LibraryMeme[] = rows.map((m) => ({
    id: m.id,
    name: m.name,
    durationMs: m.durationMs,
    fileSize: m.fileSize,
    checksum: m.checksum,
    filename: m.filename,
    downloadPath: `/api/memes/${m.id}/download`,
  }))

  const revision = createHash('sha1').update(JSON.stringify(memes)).digest('hex').slice(0, 16)
  cached = { revision, memes }
  cachedAt = Date.now()
  return cached
}
