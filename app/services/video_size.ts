import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import app from '@adonisjs/core/services/app'
import HelperFile from '#models/helper_file'

/**
 * Size in bytes of a video under storage/videos (null when there is no such
 * file), cached per filename. Lets clients match an on-device copy of a room's
 * video (auto-attach). A room file may be re-created under the same name
 * (`<slug>.<ext>` after its room was deleted), so whoever deletes or renames a
 * video calls {@link forgetVideoSize}. Missing files are re-checked after a
 * minute.
 */
const sizes = new Map<string, { size: number | null; at: number }>()
const MISSING_TTL_MS = 60_000
const MAX_ENTRIES = 5000

export async function videoFileSize(filename: string | null | undefined): Promise<number | null> {
  if (!filename) return null
  const name = basename(filename)
  if (!name || name.startsWith('.')) return null
  const cached = sizes.get(name)
  if (cached && (cached.size !== null || Date.now() - cached.at < MISSING_TTL_MS)) return cached.size
  let size: number | null = null
  try {
    const info = await stat(app.makePath('storage/videos', name))
    size = info.isFile() ? info.size : null
  } catch {
    size = null
  }
  if (size === null) {
    // A file kept on a storage helper: its size is recorded when it is stored.
    const kept = await HelperFile.findBy('filename', name).catch(() => null)
    if (kept) size = kept.size
  }
  if (sizes.size >= MAX_ENTRIES) sizes.clear()
  sizes.set(name, { size, at: Date.now() })
  return size
}

export function forgetVideoSize(filename: string | null | undefined): void {
  if (filename) sizes.delete(basename(filename))
}
