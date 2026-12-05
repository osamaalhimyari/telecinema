/**
 * Resolves a public Telegram channel post (`https://t.me/<channel>/<id>`) to
 * the direct URL of its video, using the post's public web preview
 * (`?embed=1`) — no Telegram account involved. The URL is then handed to the
 * normal link downloader.
 *
 * Limits: public channels only, and only videos Telegram exposes in the web
 * preview. Failures surface as a real error, never a guessed URL.
 */

export class TelegramError extends Error {}

const POST_RE = /^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{3,64})\/(\d{1,12})/i

export function isTelegramUrl(value: string): boolean {
  return POST_RE.test(value.trim())
}

export async function resolveTelegramPost(link: string): Promise<string> {
  const match = POST_RE.exec(link.trim())
  if (!match) throw new TelegramError('telegram_invalid_link')
  const [, channel, postId] = match

  let html: string
  try {
    const res = await fetch(`https://t.me/${channel}/${postId}?embed=1&mode=tme`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TeleCinema/1.0)' },
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new TelegramError(`telegram_http_${res.status}`)
    html = await res.text()
  } catch (error) {
    if (error instanceof TelegramError) throw error
    throw new TelegramError('telegram_unreachable')
  }

  // The preview renders the clip as <video src="https://cdn…/file/….mp4">.
  const video = /<video[^>]+src="([^"]+)"/i.exec(html)?.[1]
  if (!video) {
    if (/tgme_widget_message_error|Post not found/i.test(html)) {
      throw new TelegramError('telegram_post_not_found')
    }
    throw new TelegramError('telegram_no_public_video')
  }
  const url = video.replace(/&amp;/g, '&')
  if (!/^https:\/\//i.test(url)) throw new TelegramError('telegram_no_public_video')
  return url
}
