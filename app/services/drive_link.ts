/**
 * Google Drive share links open a web page, not the file. This turns one
 * into the direct file link (which answers `video/mp4` and supports seeking),
 * so it can be streamed or downloaded like any other link. Other links are
 * returned unchanged. The file must be shared as "anyone with the link".
 */
const DRIVE_HOST = /^(?:drive|docs)\.google\.com$/i
const DIRECT_HOST = /^drive\.usercontent\.google\.com$/i

export function driveFileId(link: string): string | null {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    return null
  }
  if (!DRIVE_HOST.test(url.hostname) && !DIRECT_HOST.test(url.hostname)) return null
  const id = /\/file\/d\/([\w-]{10,})/.exec(url.pathname)?.[1] ?? url.searchParams.get('id')
  return id && /^[\w-]{10,}$/.test(id) ? id : null
}

export function directVideoUrl<T extends string | null | undefined>(link: T): T | string {
  if (typeof link !== 'string') return link
  const id = driveFileId(link)
  return id ? `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t` : link
}
