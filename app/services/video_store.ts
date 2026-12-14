/*
|--------------------------------------------------------------------------
| Video store — where a room's video file lives
|--------------------------------------------------------------------------
|
| Rooms and episodes point at their video by `video_filename`. Most files are
| on this server's disk (`storage/videos`); a file listed in `helper_files`
| lives on a storage helper instead. Code that deletes or locates a video asks
| here, so both places behave the same.
|
*/

import { unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import app from '@adonisjs/core/services/app'
import HelperFile from '#models/helper_file'
import StorageHelper from '#models/storage_helper'
import { helperRequest } from '#services/storage_helpers'
import { forgetVideoSize } from '#services/video_size'

/** The helper and row for a file kept on a helper, or null for a local file. */
export async function helperFileFor(
  filename: string | null | undefined
): Promise<{ file: HelperFile; helper: StorageHelper } | null> {
  if (!filename) return null
  const file = await HelperFile.findBy('filename', basename(filename))
  if (!file) return null
  const helper = await StorageHelper.find(file.helperId)
  return helper ? { file, helper } : null
}

/**
 * Deletes a video file wherever it lives. For a helper file the helper is told
 * to delete it; when the helper cannot be reached the row is still removed
 * (the admin's "Check files" finds what is left behind). Never throws.
 */
export async function removeVideoFile(filename: string): Promise<void> {
  const name = basename(filename)
  forgetVideoSize(name)
  const found = await helperFileFor(name).catch(() => null)
  if (found) {
    await helperRequest(found.helper, 'DELETE', `/files/${encodeURIComponent(name)}`).catch(() => {})
    await found.file.delete().catch(() => {})
    return
  }
  await HelperFile.query().where('filename', name).delete().catch(() => {})
  await unlink(app.makePath('storage/videos', name)).catch(() => {})
}
