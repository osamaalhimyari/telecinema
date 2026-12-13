import app from '@adonisjs/core/services/app'
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { publicBaseUrl } from '#services/access'

/**
 * Images pasted into Admin → Send notification as a `data:image/…;base64,…`
 * value. A notification can only carry a link, so the picture is saved under
 * `storage/push` and served from `/push-image/<file>`.
 */
const DIR = 'storage/push'
const TYPES: Record<string, string> = { jpeg: 'jpg', jpg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' }
const KEEP_MS = 30 * 24 * 60 * 60 * 1000

/** Android shows a notification image only up to about 1 MB. */
export const PUSH_IMAGE_MAX_BYTES = 1024 * 1024

/** A saved file's name: 24 hex characters and an image extension. */
export const PUSH_IMAGE_NAME = /^[a-f0-9]{24}\.(jpg|png|webp|gif)$/

export function isDataImage(value: string): boolean {
  return /^data:image\//i.test(value)
}

export function pushImagePath(name: string): string {
  return app.makePath(DIR, name)
}

/**
 * Saves a `data:image/…;base64,…` value and returns its public link.
 * Throws an Error with a message for the admin when it can't be used.
 */
export async function saveDataImage(value: string): Promise<string> {
  const match = /^data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value.trim())
  const ext = match ? TYPES[match[1].toLowerCase()] : undefined
  if (!match || !ext) throw new Error('The image must be a JPEG, PNG, WebP or GIF (data:image/…;base64,…).')
  const bytes = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
  if (bytes.length === 0) throw new Error('The image is empty.')
  if (bytes.length > PUSH_IMAGE_MAX_BYTES) throw new Error('The image is too large (1 MB at most).')

  await mkdir(app.makePath(DIR), { recursive: true })
  const name = `${randomBytes(12).toString('hex')}.${ext}`
  await writeFile(pushImagePath(name), bytes)
  void removeOld()
  return `${publicBaseUrl()}/push-image/${name}`
}

/** Old pictures are no longer shown by any phone: remove them after 30 days. */
async function removeOld() {
  try {
    for (const name of await readdir(app.makePath(DIR))) {
      if (!PUSH_IMAGE_NAME.test(name)) continue
      const info = await stat(pushImagePath(name))
      if (Date.now() - info.mtimeMs > KEEP_MS) await unlink(pushImagePath(name)).catch(() => {})
    }
  } catch {}
}
