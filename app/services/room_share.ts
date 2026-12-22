import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import app from '@adonisjs/core/services/app'
import encryption from '@adonisjs/core/services/encryption'
import Room from '#models/room'
import type User from '#models/user'
import { publicBaseUrl } from '#services/access'

/**
 * Copy-room share links (`/r/<token>`). A member of a room's group creates a
 * link; anyone signed in who opens it gets their own copy of the room in one
 * of their own groups. The copy points at the same stored video / torrent /
 * source, so nothing is downloaded again; `room_remover` keeps a shared file
 * until its last room is gone.
 *
 * The token is the room id + slug signed with APP_KEY (purpose `room_share`):
 * it cannot be forged or guessed, does not expire, and stops working when the
 * room is deleted (a reused id would not match the slug).
 */
const PURPOSE = 'room_share'

export function shareToken(room: Room): string {
  return encryption.getMessageVerifier().sign({ r: room.id, s: room.slug }, undefined, PURPOSE)
}

export function shareUrl(token: string): string {
  return `${publicBaseUrl()}/r/${token}`
}

/** The room a share token points at, or null (bad token / room gone). */
export async function roomFromShareToken(token: string): Promise<Room | null> {
  let payload: { r?: unknown; s?: unknown } | null = null
  try {
    payload = encryption.getMessageVerifier().unsign(String(token ?? ''), PURPOSE)
  } catch {
    return null
  }
  if (!payload || typeof payload !== 'object') return null
  const id = Number(payload.r)
  if (!Number.isInteger(id) || id <= 0) return null
  const room = await Room.find(id)
  if (!room || room.slug !== payload.s) return null
  return room
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name) || 'room'
  let slug = base
  while (await Room.findBy('slug', slug)) {
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`
  }
  return slug
}

/**
 * The copy gets its own subtitle file (a few KB): the subtitle is replaced or
 * cleared per room, and some of those paths delete the old file.
 */
async function copySubtitle(filename: string | null, slug: string): Promise<string | null> {
  if (!filename) return null
  const src = basename(filename)
  const ext = extname(src) || '.srt'
  const fresh = `${slug}-${randomUUID().slice(0, 12)}${ext}`
  try {
    await copyFile(app.makePath('storage/subtitles', src), app.makePath('storage/subtitles', fresh))
    return fresh
  } catch {
    // Source missing or unreadable: share the name (room_remover keeps a
    // file that another room still references).
    return filename
  }
}

/**
 * Creates [user]'s copy of [source] in [groupId]: same name, type, video /
 * source fields, poster, category, IMDb id, reactions and subtitle settings;
 * new slug, no password, zero views.
 */
export async function copyRoom(source: Room, groupId: number, user: User): Promise<Room> {
  const slug = await uniqueSlug(source.name)
  const room = await Room.create({
    name: source.name,
    slug,
    roomType: source.roomType,
    videoFilename: source.videoFilename ?? '',
    thumbnailFilename: source.thumbnailFilename ?? '',
    externalUrl: source.externalUrl,
    magnet: source.magnet,
    torrentDir: source.torrentDir,
    streamKind: source.streamKind,
    streamSource: source.streamSource,
    streamRef: source.streamRef,
    streamHeaders: source.streamHeaders,
    streamRelay: source.streamRelay ?? false,
    subtitleFilename: await copySubtitle(source.subtitleFilename, slug),
    subtitleOffset: source.subtitleOffset ?? 0,
    subtitleWeight: source.subtitleWeight ?? 500,
    subtitleSize: source.subtitleSize ?? 28,
    // A locked room stays locked: sharing must not remove its password.
    passwordHash: source.passwordHash ?? null,
    isUserCreated: true,
    viewCount: 0,
    category: source.category,
    imdbId: source.imdbId,
    episodeTitle: source.episodeTitle ?? null,
    reactions: source.reactions,
    groupId,
    createdBy: user.id,
  })
  await room.refresh()
  return room
}
