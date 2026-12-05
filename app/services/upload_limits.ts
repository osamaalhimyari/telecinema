import { getSetting, getSettingSync } from '#services/app_settings'

/**
 * Upload / download limits, edited from the admin panel (Settings → Uploads
 * & downloads). One source for the app API, the website and the download
 * services, which used to each hold their own copy of these constants.
 */

export async function videoSizeLimit(): Promise<string> {
  return `${await getSetting<number>('uploads', 'max_video_gb')}gb`
}

/** Same limit in bytes, for the streaming download services. */
export function videoSizeLimitBytes(): number {
  return getSettingSync<number>('uploads', 'max_video_gb') * 1024 ** 3
}

export async function videoExtensions(): Promise<string[]> {
  const list = await getSetting<string[]>('uploads', 'video_extensions')
  return list.map((e) => e.replace(/^\./, '').toLowerCase())
}

export function videoExtensionsSync(): string[] {
  return getSettingSync<string[]>('uploads', 'video_extensions').map((e) =>
    e.replace(/^\./, '').toLowerCase()
  )
}

export async function subtitleSizeLimit(): Promise<string> {
  return `${await getSetting<number>('uploads', 'max_subtitle_mb')}mb`
}

export async function voiceSizeLimit(): Promise<string> {
  return `${await getSetting<number>('uploads', 'max_voice_mb')}mb`
}
