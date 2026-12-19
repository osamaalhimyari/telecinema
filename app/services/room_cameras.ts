import type { Server, Socket } from 'socket.io'
import { getSettingSync } from '#services/app_settings'
import { useMediaHelper } from '#services/room_media'

/*
 * Room cameras: each phone's camera, compressed to H.264 by its own video chip,
 * is relayed through the socket like the live voice. A viewer receives only the
 * cameras it asked for (`cam_watch`), so a hidden camera costs no data, and old
 * apps (which never ask) receive nothing. The website sends and shows cameras
 * too (public/js/room_cameras.js, WebCodecs).
 *
 * Video must never delay the voice or the sync events on the same connection:
 * a frame is dropped as soon as a viewer's connection has a little backlog,
 * and that viewer then waits for the next full frame (key frame) instead of
 * getting a broken picture.
 */

interface CameraInfo {
  name: string
  width: number
  height: number
  rotation: number
}

/** slug → sender socket id → camera. */
const cameras = new Map<string, Map<string, CameraInfo>>()
/** sender socket id → viewer socket ids. */
const watchers = new Map<string, Set<string>>()
/** sender socket id → viewers that skipped frames and wait for a key frame. */
const waitingKey = new Map<string, Set<string>>()
const frameRate = new Map<string, { windowStart: number; count: number }>()
const keyAskedAt = new Map<string, number>()

const MAX_FRAME_BYTES = 64 * 1024
const MAX_FRAMES_PER_SEC = 40
/**
 * Packets already waiting on a viewer's connection before video is skipped
 * (a frame is 2 packets: the message and its binary; the voice allows 12).
 */
const MAX_QUEUED = 4
/** At most one key-frame request per camera this often. */
const KEY_ASK_MS = 1000

const enabled = () => getSettingSync<boolean>('camera', 'enabled')
const maxCameras = () => getSettingSync<number>('camera', 'max_cameras')

function slugOf(socket: Socket): string | null {
  const slug = socket.data.roomSlug
  return typeof slug === 'string' && slug.length > 0 && socket.rooms.has(slug) ? slug : null
}

function int(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}

function listOf(slug: string) {
  return [...(cameras.get(slug) ?? new Map<string, CameraInfo>()).entries()].map(([id, c]) => ({ id, ...c }))
}

/** Whether this server relays a camera in [slug] now. */
export function roomHasCameras(slug: string): boolean {
  return (cameras.get(slug)?.size ?? 0) > 0
}

/** What a newcomer needs: the cameras now on and whether cameras are allowed. */
export function cameraListPayload(slug: string) {
  return { enabled: enabled(), max: maxCameras(), items: listOf(slug) }
}

/** Ask [senderId]'s phone for a key frame (rate-limited per camera). */
function askKey(server: Server, senderId: string) {
  const now = Date.now()
  if (now - (keyAskedAt.get(senderId) ?? 0) < KEY_ASK_MS) return
  keyAskedAt.set(senderId, now)
  server.to(senderId).emit('cam_key')
}

/**
 * Turns off [socket]'s camera in [slug] (if on) and forgets it as a viewer.
 * Called on `cam_end`, leaving the room and disconnecting.
 */
export function endCamera(server: Server, socket: Socket, slug: string): void {
  const room = cameras.get(slug)
  if (room?.delete(socket.id)) {
    if (room.size === 0) cameras.delete(slug)
    server.to(slug).emit('cam_end', { id: socket.id })
  }
  watchers.delete(socket.id)
  waitingKey.delete(socket.id)
  frameRate.delete(socket.id)
  keyAskedAt.delete(socket.id)
  for (const set of watchers.values()) set.delete(socket.id)
  for (const set of waitingKey.values()) set.delete(socket.id)
}

function relayFrame(server: Server, sender: Socket, slug: string, key: boolean, data: unknown) {
  const viewers = watchers.get(sender.id)
  if (!viewers?.size) return
  let waiting = waitingKey.get(sender.id)
  for (const id of viewers) {
    const viewer = server.sockets.sockets.get(id)
    if (!viewer || !viewer.rooms.has(slug)) {
      viewers.delete(id)
      waiting?.delete(id)
      continue
    }
    if (!key && waiting?.has(id)) continue
    const queued = (viewer.conn as unknown as { writeBuffer?: unknown[] }).writeBuffer?.length ?? 0
    if (queued > MAX_QUEUED) {
      if (!waiting) waitingKey.set(sender.id, (waiting = new Set()))
      waiting.add(id)
      askKey(server, sender.id)
      continue
    }
    if (key) waiting?.delete(id)
    viewer.compress(false).emit('cam_frame', { id: sender.id, key, data })
  }
}

/**
 * [liveOnMain] says whether this server relays a live mic in a room now (the
 * live talk lives in `start/socket.ts`).
 */
export function registerCameraHandlers(server: Server, socket: Socket, liveOnMain: (slug: string) => boolean): void {
  /** My camera on: `{ width, height, rotation }`. Answers `cam_full` / `cam_off` when refused. */
  socket.on('cam_start', async (payload: { width?: unknown; height?: unknown; rotation?: unknown }) => {
    const slug = slugOf(socket)
    if (!slug) return
    if (!enabled()) return void socket.emit('cam_off')
    // On a media helper the camera goes there; the member was just told where.
    if (await useMediaHelper(server, socket, slug, () => roomHasCameras(slug) || liveOnMain(slug))) return
    if (slugOf(socket) !== slug) return
    let room = cameras.get(slug)
    if (!room) cameras.set(slug, (room = new Map()))
    if (!room.has(socket.id) && room.size >= maxCameras()) return void socket.emit('cam_full', { max: maxCameras() })
    const info: CameraInfo = {
      name: typeof socket.data.displayName === 'string' ? socket.data.displayName : '',
      width: int(payload?.width, 16, 1920, 320),
      height: int(payload?.height, 16, 1920, 240),
      rotation: [0, 90, 180, 270].includes(Number(payload?.rotation)) ? Number(payload?.rotation) : 0,
    }
    room.set(socket.id, info)
    socket.to(slug).emit('cam_start', { id: socket.id, ...info })
  })

  /** One piece of H.264 (`{ key, data }`), passed on to the viewers of this camera. */
  socket.on('cam_frame', (payload: { key?: unknown; data?: unknown }) => {
    const slug = slugOf(socket)
    if (!slug || !cameras.get(slug)?.has(socket.id)) return
    const data = payload?.data
    const size = data instanceof ArrayBuffer ? data.byteLength : ArrayBuffer.isView(data) ? data.byteLength : -1
    if (size <= 0 || size > MAX_FRAME_BYTES) return
    const now = Date.now()
    const rate = frameRate.get(socket.id)
    if (!rate || now - rate.windowStart >= 1000) frameRate.set(socket.id, { windowStart: now, count: 1 })
    else if (++rate.count > MAX_FRAMES_PER_SEC) return
    relayFrame(server, socket, slug, payload?.key === true, data)
  })

  /** The cameras I want to see (`{ ids }`); every other camera stops sending to me. */
  socket.on('cam_watch', (payload: { ids?: unknown }) => {
    const slug = slugOf(socket)
    if (!slug) return
    const room = cameras.get(slug)
    const wanted = new Set(
      Array.isArray(payload?.ids) ? payload.ids.filter((id): id is string => typeof id === 'string' && !!room?.has(id)) : []
    )
    for (const [senderId, set] of watchers) {
      if (!wanted.has(senderId)) set.delete(socket.id)
    }
    for (const senderId of wanted) {
      if (senderId === socket.id) continue
      let set = watchers.get(senderId)
      if (!set) watchers.set(senderId, (set = new Set()))
      if (set.has(socket.id)) continue
      set.add(socket.id)
      // A new viewer can only start from a full frame.
      let waiting = waitingKey.get(senderId)
      if (!waiting) waitingKey.set(senderId, (waiting = new Set()))
      waiting.add(socket.id)
      askKey(server, senderId)
    }
  })

  /** A viewer whose picture broke asks that camera for a full frame. */
  socket.on('cam_key', (payload: { id?: unknown }) => {
    const slug = slugOf(socket)
    const id = typeof payload?.id === 'string' ? payload.id : ''
    if (slug && cameras.get(slug)?.has(id) && watchers.get(id)?.has(socket.id)) askKey(server, id)
  })

  socket.on('cam_end', () => {
    const slug = slugOf(socket)
    if (slug) endCamera(server, socket, slug)
  })
}
