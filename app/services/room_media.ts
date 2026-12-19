import type { Server, Socket } from 'socket.io'
import logger from '@adonisjs/core/services/logger'
import { getSettingSync } from '#services/app_settings'
import {
  closeMediaRoom,
  mediaHelperById,
  mediaHelpersOn,
  mediaTicket,
  pickMediaHelper,
  refreshMediaHelper,
} from '#services/media_helpers'

/*
 * Which media helper (if any) carries a room's cameras and live voice now.
 *
 * - A room gets a helper only at the moment it starts using media (the first
 *   camera or open mic): the least busy helper right then.
 * - When every camera and mic in the room has been off for a while, the room
 *   lets the helper go; the next start chooses again. A room is never tied
 *   to one helper.
 * - Every member must be able to use helpers (`media: 1` in `join_room`).
 *   With an older app in the room, media stays on this server, so everybody
 *   still sees and hears everybody.
 * - A helper that stops answering is replaced by the next least busy one, or
 *   by this server when none is left.
 *
 * Members learn where to send media from `media_server`: `{ url, ticket }`
 * for a helper, `{ url: null }` for this server.
 */

interface RoomMedia {
  helperId: number
  url: string
  /** Helpers that failed for this room since it last picked. */
  failed: number[]
}

const roomMedia = new Map<string, RoomMedia>()
const picking = new Map<string, Promise<boolean>>()
const releaseTimers = new Map<string, NodeJS.Timeout>()
const lostAskedAt = new Map<string, number>()

/** A room with no camera and no open mic keeps its helper this long. */
const RELEASE_AFTER_MS = 2 * 60 * 1000
/** One "I lost the media server" per member this often. */
const LOST_EVERY_MS = 3000

function memberSockets(server: Server, slug: string): Socket[] {
  const ids = server.sockets.adapter.rooms.get(slug)
  if (!ids) return []
  const out: Socket[] = []
  for (const id of ids) {
    const s = server.sockets.sockets.get(id)
    if (s) out.push(s)
  }
  return out
}

function everyoneCan(server: Server, slug: string): boolean {
  const sockets = memberSockets(server, slug)
  return sockets.length > 0 && sockets.every((s) => s.data.mediaOk === true)
}

function camRules() {
  return {
    enabled: getSettingSync<boolean>('camera', 'enabled'),
    max: getSettingSync<number>('camera', 'max_cameras'),
  }
}

async function sendTicket(socket: Socket, slug: string, room: RoomMedia): Promise<boolean> {
  const helper = await mediaHelperById(room.helperId)
  if (!helper) return false
  const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : ''
  socket.emit('media_server', {
    url: room.url,
    ticket: mediaTicket(helper, { slug, id: socket.id, name }, camRules()),
  })
  return true
}

function cancelRelease(slug: string) {
  const timer = releaseTimers.get(slug)
  if (timer) clearTimeout(timer)
  releaseTimers.delete(slug)
}

/** Takes the room off its helper and tells every member to use this server. */
function backToMain(server: Server, slug: string) {
  cancelRelease(slug)
  const room = roomMedia.get(slug)
  if (!room) return
  roomMedia.delete(slug)
  server.to(slug).emit('media_server', { url: null })
  void mediaHelperById(room.helperId).then((helper) => helper && closeMediaRoom(helper, slug))
}

async function moveRoom(server: Server, slug: string, skip: number[]): Promise<boolean> {
  const helper = await pickMediaHelper(skip)
  // The room may have changed while the helpers were asked.
  if (!helper || !everyoneCan(server, slug)) return false
  const room: RoomMedia = { helperId: helper.id, url: helper.url, failed: skip }
  roomMedia.set(slug, room)
  cancelRelease(slug)
  for (const socket of memberSockets(server, slug)) await sendTicket(socket, slug, room)
  logger.info({ slug, helper: helper.name }, '[media] room uses a media helper')
  return true
}

/** After a camera or mic went off, or a member left: let the helper go once the room is quiet. */
function reconsider(server: Server, slug: string) {
  if (!roomMedia.has(slug)) return
  const sockets = memberSockets(server, slug)
  if (sockets.length === 0) {
    cancelRelease(slug)
    const room = roomMedia.get(slug)!
    roomMedia.delete(slug)
    void mediaHelperById(room.helperId).then((helper) => helper && closeMediaRoom(helper, slug))
    return
  }
  if (sockets.some((s) => s.data.mediaActive === true)) return cancelRelease(slug)
  if (releaseTimers.has(slug)) return
  const timer = setTimeout(() => {
    releaseTimers.delete(slug)
    if (memberSockets(server, slug).some((s) => s.data.mediaActive === true)) return
    backToMain(server, slug)
  }, RELEASE_AFTER_MS)
  timer.unref()
  releaseTimers.set(slug, timer)
}

/**
 * Called when a member turns a camera or a live mic on, before this server
 * relays it. `true`: the room's media is (now) on a helper and the member was
 * told where, so this server must not relay. `false`: relay here as before.
 * [mainBusy] says whether this server is already relaying media for the room.
 */
export async function useMediaHelper(
  server: Server,
  socket: Socket,
  slug: string,
  mainBusy: () => boolean
): Promise<boolean> {
  try {
    const room = roomMedia.get(slug)
    if (room) {
      if (await sendTicket(socket, slug, room)) return true
      backToMain(server, slug)
      return false
    }
    if (mainBusy() || !everyoneCan(server, slug) || !(await mediaHelpersOn())) return false
    let pick = picking.get(slug)
    if (!pick) {
      pick = moveRoom(server, slug, []).finally(() => picking.delete(slug))
      picking.set(slug, pick)
    }
    if (!(await pick)) return false
    // Media may have started on this server while the helpers were asked.
    if (mainBusy()) {
      backToMain(server, slug)
      return false
    }
    return true
  } catch (error) {
    logger.warn({ err: error, slug }, '[media] choosing a media helper failed')
    return false
  }
}

/** A member entered [slug]. [canUseHelpers]: its app knows `media_server`. */
export function mediaOnJoin(server: Server, socket: Socket, slug: string, canUseHelpers: boolean) {
  socket.data.mediaOk = canUseHelpers
  socket.data.mediaActive = false
  const room = roomMedia.get(slug)
  if (!room) return
  if (!canUseHelpers) return backToMain(server, slug)
  void sendTicket(socket, slug, room).then((ok) => {
    if (!ok) backToMain(server, slug)
  })
}

/** A member left [slug] (or disconnected). Call after it is out of the room. */
export function mediaOnLeave(server: Server, socket: Socket, slug: string) {
  socket.data.mediaActive = false
  lostAskedAt.delete(socket.id)
  reconsider(server, slug)
}

export function registerMediaHandlers(server: Server, socket: Socket): void {
  const slugOf = () => {
    const slug = socket.data.roomSlug
    return typeof slug === 'string' && slug.length > 0 && socket.rooms.has(slug) ? slug : null
  }

  /** `{ active }`: whether my camera or live mic is on (sent on every change). */
  socket.on('media_state', (payload: { active?: unknown }) => {
    const slug = slugOf()
    if (!slug) return
    socket.data.mediaActive = payload?.active === true
    reconsider(server, slug)
  })

  /**
   * `{ url, hard }`: I cannot reach the media server at [url]. When it still
   * answers, the member gets a fresh ticket; when it does not (or the member
   * gave up on it: `hard`), the room moves to another helper or to this server.
   */
  socket.on('media_lost', async (payload: { url?: unknown; hard?: unknown }) => {
    const slug = slugOf()
    if (!slug) return
    const now = Date.now()
    if (now - (lostAskedAt.get(socket.id) ?? 0) < LOST_EVERY_MS) return
    lostAskedAt.set(socket.id, now)
    try {
      const room = roomMedia.get(slug)
      if (!room) return void socket.emit('media_server', { url: null })
      if (payload?.url !== room.url) return void (await sendTicket(socket, slug, room))
      const helper = await mediaHelperById(room.helperId)
      if (helper && payload?.hard !== true && (await refreshMediaHelper(helper, 2500))) {
        if (roomMedia.get(slug) === room) await sendTicket(socket, slug, room)
        return
      }
      // Another member may already have moved the room.
      if (roomMedia.get(slug) !== room) return
      const skip = [...room.failed, room.helperId]
      roomMedia.delete(slug)
      if (helper) void closeMediaRoom(helper, slug)
      if (!(await moveRoom(server, slug, skip))) server.to(slug).emit('media_server', { url: null })
    } catch (error) {
      logger.warn({ err: error, slug }, '[media] moving a room failed')
      roomMedia.delete(slug)
      server.to(slug).emit('media_server', { url: null })
    }
  })
}
