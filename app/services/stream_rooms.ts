import Room from '#models/room'
import { SourceError } from '#services/sources/errors'
import { assertPublicHost, hostMatcher, isPrivateAddress, sourceRequest } from '#services/sources/net'
import { activeSites, findSource } from '#services/sources/registry'
import { loadScript } from '#services/sources/loader'
import { runSource, type SourceResult } from '#services/sources/runner'
import { isIP } from 'node:net'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import { normalizeSubtitleToUtf8 } from '#services/opensubtitles'

/*
|--------------------------------------------------------------------------
| `stream` rooms — a direct link on another site, never downloaded
|--------------------------------------------------------------------------
|
| Direct play is the default: the viewer's player opens the link itself.
| A link from a source script that needs headers, or that the script marks
| `direct: false`, is relayed through /ext/:slug instead.
|
| `stream_ref` (from a script) = { op, input, label, quality }: running `op`
| again gives a fresh link when the stored one expires.
*/

export interface StreamFields {
  externalUrl: string
  streamKind: 'mp4' | 'hls'
  streamSource: string | null
  streamRef: string | null
  streamHeaders: string | null
  streamRelay: boolean
}

export interface StreamRef {
  op: 'find' | 'resolve' | 'episodes'
  input: unknown
  label?: string | null
  quality?: string | null
}

const VIDEO_EXT = /\.(mp4|m4v|mkv|webm|mov|m3u8)(?:$|[?#])/i

function kindOf(url: string, contentType?: string): 'mp4' | 'hls' {
  if (/\.m3u8(?:$|[?#])/i.test(url)) return 'hls'
  if (contentType && /mpegurl/i.test(contentType)) return 'hls'
  return 'mp4'
}

/**
 * A pasted link: http(s), not a private / local address, and looks like a
 * video (extension, or a video content type when the server can reach it).
 * The server not reaching the site is not a refusal on its own.
 */
export async function pastedStream(raw: string): Promise<StreamFields> {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new SourceError('stream_bad_link', 422)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SourceError('stream_bad_link', 422)
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new SourceError('source_blocked_host', 422)
  }
  if (isIP(host) && isPrivateAddress(host)) throw new SourceError('source_blocked_host', 422)
  let reachable = true
  try {
    await assertPublicHost(host)
  } catch (e) {
    if (e instanceof SourceError && e.key === 'source_blocked_host') throw new SourceError('source_blocked_host', 422)
    reachable = false // DNS failed from here: fine, viewers may still reach it
  }

  const href = url.toString()
  if (VIDEO_EXT.test(url.pathname)) {
    return { externalUrl: href, streamKind: kindOf(url.pathname), streamSource: null, streamRef: null, streamHeaders: null, streamRelay: false }
  }
  if (reachable) {
    try {
      const head = await sourceRequest(href, { method: 'GET', headers: { Range: 'bytes=0-0' }, readBody: false, timeout: 10_000 }, () => true, AbortSignal.timeout(12_000))
      const type = head.headers['content-type'] ?? ''
      if (/^video\//i.test(type) || /mpegurl/i.test(type)) {
        return { externalUrl: href, streamKind: kindOf(head.url, type), streamSource: null, streamRef: null, streamHeaders: null, streamRelay: false }
      }
    } catch {}
  }
  throw new SourceError('stream_not_video', 422)
}

/** The hosts a source script may reach (its hosts + its mirror urls). */
export async function sourceHostMatcher(key: string): Promise<(h: string) => boolean> {
  const row = await findSource(key)
  if (!row) return () => false
  const sites = await activeSites(key)
  const hosts: string[] = []
  for (const s of sites) {
    try {
      hosts.push(new URL(s.url).hostname)
    } catch {}
  }
  let metaHosts: string[] = []
  try {
    metaHosts = (await loadScript(row.key, row.version)).meta.hosts ?? []
  } catch {}
  // Same allow-list a script's own requests get (context.ts).
  return hostMatcher([...(row.hostList ?? metaHosts), ...hosts])
}

function parseRef(raw: string): StreamRef {
  let ref: StreamRef
  try {
    ref = JSON.parse(raw)
  } catch {
    throw new SourceError('stream_bad_ref', 422)
  }
  if (!ref || !['find', 'resolve', 'episodes'].includes(ref.op)) throw new SourceError('stream_bad_ref', 422)
  return ref
}

/** Runs the ref's op again and picks the same result (label + quality), else the first playable. */
async function runRef(key: string, ref: StreamRef): Promise<SourceResult> {
  let list: SourceResult[]
  if (ref.op === 'episodes') {
    const ep = await runSource(key, 'episodes', ref.input as never)
    list = (ep as unknown as { results?: SourceResult[] }).results ?? []
  } else if (ref.op === 'find') {
    list = await runSource(key, 'find', ref.input as never)
  } else {
    list = await runSource(key, 'resolve', ref.input)
  }
  const playable = list.filter((r) => r.url && r.kind !== 'magnet')
  const same =
    playable.find((r) => r.label === ref.label && r.quality === (ref.quality ?? null)) ??
    playable.find((r) => r.quality && r.quality === ref.quality) ??
    playable[0]
  if (!same) throw new SourceError('source_not_found', 404)
  return same
}

function fieldsFrom(key: string, ref: StreamRef, r: SourceResult): StreamFields {
  const headers = r.headers && Object.keys(r.headers).length ? r.headers : null
  return {
    externalUrl: r.url!,
    streamKind: r.kind === 'hls' ? 'hls' : kindOf(r.url!),
    streamSource: key,
    streamRef: JSON.stringify({ op: ref.op, input: ref.input, label: r.label, quality: r.quality }),
    streamHeaders: headers ? JSON.stringify(headers) : null,
    streamRelay: !r.direct || !!headers,
  }
}

/**
 * A link picked from a source script. The server runs the script again from
 * the ref, so the link, its headers and `direct` come from the script, not
 * from the client.
 */
export async function sourceStream(key: string, rawRef: string): Promise<StreamPick> {
  const ref = parseRef(rawRef)
  const r = await runRef(key, ref)
  return { fields: fieldsFrom(key, ref, r), subtitle: r.subtitle ?? null }
}

/** Stream fields + the subtitle url the script gave (null for pasted links). */
export interface StreamPick {
  fields: StreamFields
  subtitle: string | null
}

/** Gets a fresh link for a room whose stored one expired. Throttled per room. */
const lastRefresh = new Map<number, number>()
export async function refreshStream(room: Room): Promise<boolean> {
  if (room.roomType !== 'stream' || !room.streamSource || !room.streamRef) return false
  const now = Date.now()
  if (now - (lastRefresh.get(room.id) ?? 0) < 60_000) return false
  lastRefresh.set(room.id, now)
  const ref = parseRef(room.streamRef)
  const r = await runRef(room.streamSource, ref)
  const f = fieldsFrom(room.streamSource, ref, r)
  if (f.externalUrl === room.externalUrl) return false
  room.merge(f)
  await room.save()
  return true
}

export function headersOf(room: Room): Record<string, string> {
  if (!room.streamHeaders) return {}
  try {
    const h = JSON.parse(room.streamHeaders)
    return h && typeof h === 'object' ? h : {}
  } catch {
    return {}
  }
}

/**
 * Stream fields for a create / add-video request: a source script's ref when
 * `streamSource` is set, else the pasted `videoUrl`. Throws a SourceError
 * (its key is the message shown to the user).
 */
export async function streamFieldsFor(input: {
  videoUrl?: string | null
  streamSource?: string | null
  streamRef?: string | null
}): Promise<StreamPick> {
  if (input.streamSource) {
    if (!input.streamRef) throw new SourceError('stream_bad_ref', 422)
    return sourceStream(input.streamSource, input.streamRef)
  }
  if (!input.videoUrl) throw new SourceError('stream_bad_link', 422)
  return { fields: await pastedStream(input.videoUrl), subtitle: null }
}

/**
 * Saves a subtitle url from a source script as the room's subtitle (same
 * storage and UTF-8 normalising as an uploaded one). Fetched inside the
 * script's allowed hosts, max 2 MB. Best effort: a failure leaves no subtitle.
 */
export async function saveScriptSubtitle(room: Room, url: string | null): Promise<void> {
  if (!url || !room.streamSource) return
  try {
    const allowed = await sourceHostMatcher(room.streamSource)
    const res = await sourceRequest(url, { maxBytes: 2 * 1024 * 1024, timeout: 15_000 }, allowed, AbortSignal.timeout(20_000))
    if (res.status !== 200 || !res.body.trim()) return
    const ext = /\.vtt(?:$|[?#])/i.test(res.url) || res.body.trimStart().startsWith('WEBVTT') ? 'vtt' : 'srt'
    const filename = `${room.slug}-${randomUUID().slice(0, 12)}.${ext}`
    await mkdir(app.makePath('storage/subtitles'), { recursive: true })
    await writeFile(app.makePath('storage/subtitles', filename), normalizeSubtitleToUtf8(Buffer.from(res.body, 'utf8')))
    room.subtitleFilename = filename
    room.subtitleOffset = 0
    await room.save()
  } catch {
    /* no subtitle */
  }
}
