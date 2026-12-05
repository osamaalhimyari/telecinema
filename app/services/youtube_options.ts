import { existsSync } from 'node:fs'
import { getSettingSync, settingFilePath } from '#services/app_settings'

/**
 * yt-dlp options configured from the admin panel (Settings → YouTube): the
 * signed-in cookies file (the "YouTube account") and an optional proxy. Shared
 * by the stream resolver and the downloader.
 */
export function ytDlpAccountArgs(): string[] {
  const args: string[] = []
  const cookies = settingFilePath('youtube', 'cookies')
  if (cookies && existsSync(cookies)) args.push('--cookies', cookies)
  const proxy = getSettingSync<string>('youtube', 'proxy')
  if (proxy) args.push('--proxy', proxy)
  return args
}

/** Admin-set yt-dlp binary path (falls back to YT_DLP_PATH), or '' for auto. */
export function ytDlpPathOverride(): string {
  return getSettingSync<string>('youtube', 'ytdlp_path')
}

/** Admin-set ffmpeg binary path (falls back to FFMPEG_PATH), or '' for auto. */
export function ffmpegPathOverride(): string {
  return getSettingSync<string>('youtube', 'ffmpeg_path')
}
