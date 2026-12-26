/*
|--------------------------------------------------------------------------
| Socket.io — real-time watch-party synchronization
|--------------------------------------------------------------------------
|
| This module owns all of the real-time logic. It keeps an in-memory map of
| per-room "master" playback state and relays control events between every
| client currently watching the same room.
|
| The Socket.io server is attached to the existing AdonisJS Node HTTP server
| by `providers/socket_provider.ts` once the server is listening.
|
*/

import { unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import { Server, type Socket } from 'socket.io'
import type { Server as HttpServer } from 'node:http'
import app from '@adonisjs/core/services/app'
import { Secret } from '@adonisjs/core/helpers'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Group from '#models/group'
import Room from '#models/room'
import User from '#models/user'
import { authEnforced, isMember, userGroupIds } from '#services/access'
import { recordWatch } from '#services/watch_history'
import { memberActions, readPermissions, type RoomAction, type RoomPermissions } from '#services/room_permissions'
import { getSettingSync } from '#services/app_settings'
import { cameraListPayload, endCamera, registerCameraHandlers, roomHasCameras } from '#services/room_cameras'
import { socketDeviceGate } from '#services/device_gate'
import { mediaOnJoin, mediaOnLeave, registerMediaHandlers, useMediaHelper } from '#services/room_media'
import {
  clearRoomEvents,
  forgetRoomEvents,
  recordRoomEvent,
  setRoomEpisode,
} from '#services/room_events'

/**
 * The authoritative playback state for a single room.
 */
interface RoomState {
  isPlaying: boolean
  currentTime: number
  /** Date.now() of the last state change — used to extrapolate drift. */
  lastUpdated: number
  viewerCount: number
  /** Playback rate (0.5..2). Synchronized across the room. */
  playbackRate: number
  /**
   * True iff the buffer-watchdog (not a user) caused the current pause.
   * Used so manual play/pause overrides the watchdog and auto-resume
   * only fires when we're the ones who paused.
   */
  autoPausedForBuffering: boolean
}

/**
 * A single chat message inside a room. We keep only a small ring buffer
 * per-room so new joiners can see recent context — full history is not
 * persisted to the database.
 */
interface ChatMessage {
  id: string
  name: string
  text: string
  /** ms since epoch — for relative rendering on each client. */
  ts: number
  /**
   * Client-generated nonce, echoed back unchanged. Lets the sender reconcile
   * its optimistic bubble with the delivered copy, and lets us drop a duplicate
   * if a flaky client re-sends the same message after a reconnect.
   */
  clientId?: string
  /**
   * Voice message: the uploaded clip's filename (served from `public/voice/`,
   * played by clients via `AppConfig.voiceUrl`). Absent for a text message.
   */
  audioUrl?: string
  /** Voice message length in ms — drives the bubble's duration display. */
  durationMs?: number
  /** The sender's account, so clients tell their own messages apart from a
   *  member with the same name. Null for a guest. */
  userId?: number | null
  /** True for an answer from the room assistant (Moby). */
  bot?: boolean
  /** The message this one answers, as it was when the answer was sent. */
  replyTo?: ChatQuote
  /** People in the room this message calls with `@name`. */
  mentions?: { userId: number; name: string }[]
}

/** A short copy of the message a reply answers, made by the server. */
interface ChatQuote {
  id: string
  name: string
  /** Its text, shortened; empty for a voice message. */
  text: string
  userId?: number | null
  voice?: boolean
  bot?: boolean
}

const CHAT_HISTORY_LIMIT = 80
/** Longest quoted text kept in a reply. */
const CHAT_QUOTE_LENGTH = 140
/** Most people one message may mention. */
const CHAT_MENTIONS_MAX = 10
/** The room assistant's name in chat (people call it with `@moby`). */
const BOT_NAME = 'Moby'
/** Chat limits are edited from the admin panel (Settings → Room chat). */
const chatMaxLength = () => getSettingSync<number>('chat', 'max_length')
const chatRateWindowMs = () => getSettingSync<number>('chat', 'rate_window_sec') * 1000
const chatRateMax = () => getSettingSync<number>('chat', 'rate_max')

/**
 * Soundboard rate limit. Deliberately loose: stutter-tapping a clip is the whole
 * point ("fh fh fh FAHHHH"), so this has to sit above what a thumb can do —
 * ~8/second sustained — while still capping a scripted flood.
 */
const MEME_RATE_WINDOW_MS = 3000
const MEME_RATE_MAX = 25

/**
 * Payloads exchanged with clients.
 */
interface JoinRoomPayload {
  roomSlug?: unknown
  /** 1 when the app can send cameras and live voice through a media helper. */
  media?: unknown
}

interface ControlPayload {
  action?: unknown
  currentTime?: unknown
  rate?: unknown
}

interface ChatPayload {
  text?: unknown
  clientId?: unknown
  /** `'moby'`: the text is the assistant's answer to this sender's question. */
  bot?: unknown
  /** Id of the message in this room that this one answers. */
  replyTo?: unknown
  /** Account ids of the people in the room this message mentions. */
  mentions?: unknown
}

interface BufferStatePayload {
  buffering?: unknown
}

/**
 * In-memory master state for every room, keyed by room slug.
 */
const rooms = new Map<string, RoomState>()

/**
 * Name of the Socket.io room that home-page clients join so they can receive
 * live viewer-count updates for every room.
 */
const HOME_CHANNEL = 'home'

/**
 * Tracks connected users per room: socketId -> { name, slug }
 */
const roomUsers = new Map<
  string,
  Map<string, { name: string; userId: number | null; avatarUrl: string | null }>
>()

/**
 * Signed-in user → their connected sockets, so blocking, removing a member or
 * moving a room can reach every device of that user.
 */
const userSockets = new Map<number, Set<string>>()

/**
 * Room slug → group id, so viewer counts go only to that group's members and
 * joins can be checked without a query each time. `null` = room not found.
 * Updated when a room is created, moved or deleted.
 */
const roomGroups = new Map<string, number | null>()

async function roomGroupId(slug: string): Promise<number | null> {
  if (roomGroups.has(slug)) return roomGroups.get(slug)!
  const room = await Room.findBy('slug', slug)
  const groupId = room ? (room.groupId ?? null) : null
  if (room) roomGroups.set(slug, groupId)
  return groupId
}

/** Home channel of one group: its members receive that group's viewer counts. */
const homeOf = (groupId: number) => `home:${groupId}`

/**
 * In-memory per-room chat history. Ephemeral on purpose — a watch-party
 * room exists to enjoy "the moment together", not as a long-term archive.
 */
const roomChats = new Map<string, ChatMessage[]>()

/** Per-socket sliding window for chat rate limiting (timestamps in ms). */
const chatRateState = new Map<string, number[]>()
const memeRateState = new Map<string, number[]>()
const handRateState = new Map<string, number[]>()
/** Caps how many reactions per socket are *stored* for replay (the relay is not limited). */
const reactionRecordRate = new Map<string, number[]>()

/**
 * Jump-scare cam: the open "snap" of each room. Only its id, its time and who
 * has already answered are kept; the photos themselves are relayed and never
 * stored (not in memory after the relay, not on disk, not in the database).
 */
const roomScare = new Map<string, { id: string; at: number; sent: Set<string> }>()
const scareSnapRate = new Map<string, number[]>()
/** How long viewers have to answer a snap with their photo. */
const SCARE_WINDOW_MS = 15_000
/** A photo is a small JPEG data URL; anything bigger is dropped. */
export const SCARE_PHOTO_MAX = 160_000

/**
 * Raised hands per room: socket id → who raised it and when. In memory only;
 * a hand goes down when its owner lowers it, leaves or disconnects.
 */
const roomHands = new Map<string, Map<string, { name: string; avatarUrl: string | null; at: number }>>()

function handsList(slug: string) {
  const inner = roomHands.get(slug)
  if (!inner) return []
  return [...inner.entries()]
    .sort((a, b) => a[1].at - b[1].at)
    .map(([id, h]) => ({ id, name: h.name, avatarUrl: h.avatarUrl, at: h.at }))
}

/**
 * Who may do what in a room: its host (creator) and the members' privileges
 * (app/services/room_permissions.ts). Loaded on join, refreshed when the
 * room's settings, privileges or group change (`refreshRoomHost`).
 */
interface HostInfo {
  hostOnly: boolean
  hosts: number[]
  permissions: RoomPermissions
}
const roomHosts = new Map<string, HostInfo>()

async function hostInfo(slug: string, fresh = false): Promise<HostInfo> {
  const cached = fresh ? undefined : roomHosts.get(slug)
  if (cached) return cached
  const room = await Room.findBy('slug', slug)
  /* The host is the room's creator. Old rooms with no recorded creator fall
     back to the group owner so somebody can still control them. */
  const hosts: number[] = []
  if (room?.createdBy) hosts.push(room.createdBy)
  else if (room?.groupId) {
    const group = await Group.find(room.groupId)
    if (group?.ownerId) hosts.push(group.ownerId)
  }
  const permissions = room
    ? readPermissions(room)
    : { all: { control: false, add: false, edit: false, subtitles: false, delete: false, transfer: false }, users: {} }
  const info = { hostOnly: !!room?.hostOnly, hosts, permissions }
  roomHosts.set(slug, info)
  return info
}

/**
 * Whether this socket may do [action] in `slug`: the host always, a member by
 * the room's privileges (guests in open mode follow "all members"). Host info
 * is loaded before a socket joins, so missing info means the room was just
 * deleted: refuse.
 */
function mayDo(socket: Socket, slug: string, action: RoomAction): boolean {
  const info = roomHosts.get(slug)
  if (!info) return false
  const uid = socket.data.userId
  if (typeof uid !== 'number') return info.permissions.all[action]
  return info.hosts.includes(uid) || memberActions(info.permissions, uid)[action]
}

/** Whether this socket may play / pause / seek / change speed in `slug`. */
function mayControl(socket: Socket, slug: string): boolean {
  return mayDo(socket, slug, 'control')
}

/** The `room_host` payload: the host plus every member's privileges. */
function hostPayload(info: HostInfo) {
  return { hostOnly: info.hostOnly, hostUserIds: info.hosts, permissions: info.permissions }
}

/** Room options changed (host-only, group owner): reload and tell the room. */
export async function refreshRoomHost(slug: string): Promise<void> {
  // Reload over the old entry (never empty it first: controls arriving
  // meanwhile are still checked against the previous hosts).
  const info = await hostInfo(slug, true)
  io?.to(slug).emit('room_host', hostPayload(info))
}

/**
 * "Where the group stopped": saved to the room at most every 15 s while
 * people control playback, and always when the room empties.
 */
const positionSavedAt = new Map<string, number>()
/**
 * Rooms whose playback somebody actually played or seeked since the room was
 * (re)loaded into memory. Only those save their position — otherwise opening a
 * room and leaving without playing would overwrite the saved spot with 0.
 */
const positionTouched = new Set<string>()

function savePosition(slug: string, seconds: number, force = false): void {
  if (!positionTouched.has(slug)) return
  const now = Date.now()
  if (!force && now - (positionSavedAt.get(slug) ?? 0) < 15_000) return
  positionSavedAt.set(slug, now)
  void Room.query()
    .where('slug', slug)
    .update({
      last_position: Math.max(0, Math.round(seconds)),
      last_position_at: DateTime.now().toFormat('yyyy-MM-dd HH:mm:ss'),
    })
    .catch(() => {})
  /* Series rooms: the current episode remembers its own position too. */
  void db
    .from('room_episodes')
    .whereIn('id', db.from('rooms').where('slug', slug).whereNotNull('current_episode_id').select('current_episode_id'))
    .update({ last_position: Math.max(0, Math.round(seconds)) })
    .catch(() => {})
}

/**
 * Ready check: someone asks "everyone ready?"; playback starts for the whole
 * room once every viewer answered yes, or the starter presses "start anyway".
 * Lapses after READY_TTL_MS. In memory only.
 */
const READY_TTL_MS = 60_000
const roomReady = new Map<
  string,
  { by: string; byName: string; answers: Map<string, boolean>; endsAt: number; timer: ReturnType<typeof setTimeout> }
>()

function readyPayload(slug: string) {
  const check = roomReady.get(slug)
  if (!check) return null
  const users = getRoomUsers(slug).map((u) => ({
    id: u.id,
    name: u.name,
    avatarUrl: u.avatarUrl,
    ready: check.answers.has(u.id) ? check.answers.get(u.id)! : null,
  }))
  return { by: check.by, byName: check.byName, endsAt: check.endsAt, users }
}

function endReady(server: Server, slug: string, started: boolean): void {
  const check = roomReady.get(slug)
  if (!check) return
  clearTimeout(check.timer)
  roomReady.delete(slug)
  if (started) {
    const state = getRoomState(slug)
    state.currentTime = effectiveTime(state)
    state.isPlaying = true
    state.autoPausedForBuffering = false
    state.lastUpdated = Date.now()
    server.to(slug).emit('sync', {
      isPlaying: true,
      currentTime: state.currentTime,
      playbackRate: state.playbackRate,
      serverTime: Date.now(),
    })
  }
  server.to(slug).emit('ready_done', { started })
}

/** Re-checks a running ready check after an answer, join or leave. */
function evaluateReady(server: Server, slug: string): void {
  const check = roomReady.get(slug)
  if (!check) return
  const users = getRoomUsers(slug)
  if (!users.some((u) => u.id === check.by)) return endReady(server, slug, false)
  if (users.length > 0 && users.every((u) => check.answers.get(u.id) === true)) {
    return endReady(server, slug, true)
  }
  server.to(slug).emit('ready_check', readyPayload(slug))
}

/** Lowers a socket's hand; true when it was up. */
function lowerHand(slug: string, socketId: string): boolean {
  const inner = roomHands.get(slug)
  if (!inner?.delete(socketId)) return false
  if (inner.size === 0) roomHands.delete(slug)
  return true
}

/**
 * Per-room map of currently-buffering sockets → display name. Drives the
 * "wait for slow viewers" auto-pause: while this map has any entries for
 * a room, that room is held paused so nobody gets out of sync.
 */
const roomBuffering = new Map<string, Map<string, string>>()

function markBuffering(slug: string, socketId: string, name: string): void {
  let inner = roomBuffering.get(slug)
  if (!inner) {
    inner = new Map()
    roomBuffering.set(slug, inner)
  }
  inner.set(socketId, name)
}

function clearBuffering(slug: string, socketId: string): void {
  const inner = roomBuffering.get(slug)
  if (!inner) return
  inner.delete(socketId)
  if (inner.size === 0) roomBuffering.delete(slug)
}

function bufferingList(slug: string): { id: string; name: string }[] {
  const inner = roomBuffering.get(slug)
  if (!inner) return []
  return Array.from(inner.entries()).map(([id, name]) => ({ id, name }))
}

function pushChatMessage(slug: string, msg: ChatMessage): void {
  let log = roomChats.get(slug)
  if (!log) {
    log = []
    roomChats.set(slug, log)
  }
  log.push(msg)
  if (log.length > CHAT_HISTORY_LIMIT) {
    log.splice(0, log.length - CHAT_HISTORY_LIMIT)
  }
}

function getChatHistory(slug: string): ChatMessage[] {
  return roomChats.get(slug) ?? []
}

/**
 * The quote of a reply: looked up in the room's own messages by id, so a
 * client can only quote something that was really said here. Null when the
 * message is no longer kept (the reply is then sent as a plain message).
 */
function chatQuote(slug: string, id: unknown): ChatQuote | null {
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) return null
  const found = roomChats.get(slug)?.find((m) => m.id === id)
  if (!found) return null
  return {
    id: found.id,
    name: found.name,
    text: found.text.slice(0, CHAT_QUOTE_LENGTH),
    userId: found.userId ?? null,
    ...(found.audioUrl ? { voice: true } : {}),
    ...(found.bot ? { bot: true } : {}),
  }
}

/**
 * The people a message mentions: only accounts that are in the room now, with
 * the name the room shows for them (never a name the sender typed).
 */
function chatMentions(slug: string, raw: unknown): { userId: number; name: string }[] {
  if (!Array.isArray(raw)) return []
  const present = new Map<number, string>()
  for (const u of getRoomUsers(slug)) if (typeof u.userId === 'number') present.set(u.userId, u.name)
  const out: { userId: number; name: string }[] = []
  for (const v of raw) {
    const id = Number(v)
    if (!Number.isInteger(id) || !present.has(id) || out.some((m) => m.userId === id)) continue
    out.push({ userId: id, name: present.get(id)! })
    if (out.length >= CHAT_MENTIONS_MAX) break
  }
  return out
}

/**
 * Broadcasts a recorded voice clip to a room as a chat message — appended to the
 * room's history and emitted to every participant (the sender included, which
 * reconciles its optimistic bubble by `clientId`). Called from the HTTP
 * voice-upload endpoint: a voice message can't ride the `chat` socket handler
 * because that requires non-empty text. Idempotent on `clientId`, so a re-tried
 * upload (same nonce) re-broadcasts the stored copy instead of doubling it.
 */
export function broadcastVoiceMessage(
  slug: string,
  opts: {
    name: string
    audioUrl: string
    durationMs: number | null
    clientId?: string
    userId?: number | null
  }
): void {
  if (typeof slug !== 'string' || slug.length === 0) return

  const clientId =
    opts.clientId && opts.clientId.length > 0 ? opts.clientId.slice(0, 64) : undefined
  if (clientId) {
    const existing = roomChats.get(slug)?.find((m) => m.clientId === clientId)
    if (existing) {
      io?.to(slug).emit('chat', existing)
      return
    }
  }

  const message: ChatMessage = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: opts.name && opts.name.length > 0 ? opts.name.slice(0, 64) : 'Anonymous',
    text: '',
    ts: Date.now(),
    clientId,
    audioUrl: opts.audioUrl,
    durationMs: opts.durationMs ?? undefined,
    userId: opts.userId ?? null,
  }
  pushChatMessage(slug, message)
  io?.to(slug).emit('chat', message)
}

/**
 * Sliding-window rate limit. Records the attempt and reports whether it is
 * allowed; shared by the chat and soundboard limiters, which differ only in how
 * generous their window is.
 */
function withinRate(
  state: Map<string, number[]>,
  socketId: string,
  windowMs: number,
  max: number
): boolean {
  const now = Date.now()
  let stamps = state.get(socketId)
  if (!stamps) {
    stamps = []
    state.set(socketId, stamps)
  }
  while (stamps.length > 0 && now - stamps[0] > windowMs) {
    stamps.shift()
  }
  if (stamps.length >= max) return false
  stamps.push(now)
  return true
}

function withinChatRate(socketId: string): boolean {
  return withinRate(chatRateState, socketId, chatRateWindowMs(), chatRateMax())
}

function withinMemeRate(socketId: string): boolean {
  return withinRate(memeRateState, socketId, MEME_RATE_WINDOW_MS, MEME_RATE_MAX)
}

function addRoomUser(slug: string, socket: Socket, name: string): void {
  let users = roomUsers.get(slug)
  if (!users) {
    users = new Map()
    roomUsers.set(slug, users)
  }
  users.set(socket.id, {
    name,
    userId: typeof socket.data.userId === 'number' ? socket.data.userId : null,
    avatarUrl: typeof socket.data.avatarUrl === 'string' ? socket.data.avatarUrl : null,
  })
}

function removeRoomUser(slug: string, socketId: string): void {
  const users = roomUsers.get(slug)
  if (!users) return
  users.delete(socketId)
  if (users.size === 0) roomUsers.delete(slug)
}

function getRoomUsers(slug: string) {
  const users = roomUsers.get(slug)
  if (!users) return []
  return Array.from(users.entries()).map(([id, u]) => ({
    id,
    name: u.name,
    userId: u.userId,
    avatarUrl: u.avatarUrl,
  }))
}

function broadcastRoomUsers(server: Server, slug: string): void {
  server.to(slug).emit('room_users', { users: getRoomUsers(slug) })
}

/**
 * The Socket.io server instance. Exported so controllers (or any other part
 * of the app) can reach into it if needed.
 */
export let io: Server | undefined

/**
 * Returns the master state for a room, creating a fresh one on first access.
 */
function getRoomState(slug: string): RoomState {
  let state = rooms.get(slug)
  if (!state) {
    state = {
      isPlaying: false,
      currentTime: 0,
      lastUpdated: Date.now(),
      viewerCount: 0,
      playbackRate: 1,
      autoPausedForBuffering: false,
    }
    rooms.set(slug, state)
  }
  return state
}

/**
 * Computes the playback position "now". When the room is playing, the stored
 * `currentTime` is extrapolated forward by the elapsed wall-clock time so a
 * client that joins late lands at the correct spot.
 */
function effectiveTime(state: RoomState): number {
  if (!state.isPlaying) return state.currentTime
  const elapsed = (Date.now() - state.lastUpdated) / 1000
  return state.currentTime + elapsed * (state.playbackRate || 1)
}

/**
 * Current number of viewers inside a room. Used by the HTTP layer to refuse
 * a room deletion while other people are still watching.
 */
export function getViewerCount(slug: string): number {
  return rooms.get(slug)?.viewerCount ?? 0
}

/**
 * Forgets a room's in-memory state and tells any still-connected client that
 * the room no longer exists. Called when a room is deleted over HTTP.
 */
export function dropRoom(slug: string): void {
  cancelRoomCleanup(slug)
  liveTalkers.delete(slug)
  rooms.delete(slug)
  positionTouched.delete(slug)
  roomChats.delete(slug)
  roomUsers.delete(slug)
  roomBuffering.delete(slug)
  roomGroups.delete(slug)
  roomHands.delete(slug)
  roomHosts.delete(slug)
  positionSavedAt.delete(slug)
  const ready = roomReady.get(slug)
  if (ready) clearTimeout(ready.timer)
  roomReady.delete(slug)
  roomScare.delete(slug)
  forgetRoomEvents(slug)
  io?.to(slug).emit('room_deleted')
}

/**
 * How long a room with no viewers keeps its place before it is fully reset.
 * Long enough to cover a brief network drop or a quick room re-entry, short
 * enough never to strand an abandoned room in memory.
 */
const EMPTY_ROOM_TTL_MS = 5 * 60 * 1000

/**
 * After a join, a control that would move the room significantly *backward* is
 * treated as a fresh client's stale autoplay/seek echo and ignored — a new
 * client's player fires play/seek at ~0 before it has applied the room's
 * position, which would otherwise yank everyone back to the start.
 */
const JOIN_CONTROL_GRACE_MS = 2500
const JOIN_BACKWARD_TOLERANCE = 3

/** Pending "reset an empty room" timers, keyed by slug. */
const roomCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Cancels a scheduled empty-room reset — called when someone (re)joins. */
function cancelRoomCleanup(slug: string): void {
  const timer = roomCleanupTimers.get(slug)
  if (timer) {
    clearTimeout(timer)
    roomCleanupTimers.delete(slug)
  }
}

/**
 * Freezes an emptied room at its current position instead of zeroing it, so a
 * viewer who returns shortly after a disconnect resumes exactly where they
 * were. A full reset is scheduled for [EMPTY_ROOM_TTL_MS] later in case nobody
 * comes back.
 */
function parkRoom(slug: string, state: RoomState): void {
  state.currentTime = effectiveTime(state)
  savePosition(slug, state.currentTime, true)
  state.isPlaying = false
  state.lastUpdated = Date.now()
  state.autoPausedForBuffering = false

  cancelRoomCleanup(slug)
  roomCleanupTimers.set(
    slug,
    setTimeout(() => {
      roomCleanupTimers.delete(slug)
      const current = rooms.get(slug)
      if (current && current.viewerCount === 0) {
        rooms.delete(slug)
        positionTouched.delete(slug)
        roomChats.delete(slug)
        roomBuffering.delete(slug)
        roomUsers.delete(slug)
      }
    }, EMPTY_ROOM_TTL_MS)
  )
}

/**
 * A `{ slug: viewerCount }` snapshot of every known room.
 */
function viewerCountSnapshot(): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const [slug, state] of rooms) {
    counts[slug] = state.viewerCount
  }
  return counts
}

/**
 * Broadcasts a room's viewer count both to the watchers inside that room and
 * to every client sitting on the home page.
 */
function broadcastViewerCount(server: Server, slug: string, count: number) {
  server.to(slug).emit('viewer_count', { slug, count })
  // Legacy (not signed-in) home listeners — only exist while sign-in is not enforced.
  server.to(HOME_CHANNEL).emit('viewer_count', { slug, count })
  const groupId = roomGroups.get(slug)
  if (typeof groupId === 'number') server.to(homeOf(groupId)).emit('viewer_count', { slug, count })
}

/** Tells everyone in a room which viewers (if any) are currently buffering. */
function broadcastWaitState(server: Server, slug: string): void {
  server.to(slug).emit('wait_state', { users: bufferingList(slug) })
}

/** Allowed bounds for the shared subtitle settings (mirrored on the client). */
const SUBTITLE_OFFSET_MIN = -60
const SUBTITLE_OFFSET_MAX = 60
const SUBTITLE_WEIGHT_MIN = 100
const SUBTITLE_WEIGHT_MAX = 900
const SUBTITLE_SIZE_MIN = 14
const SUBTITLE_SIZE_MAX = 44

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Sends a room's shared subtitle settings (timing offset, weight, size) to a
 * single socket — used to seed a newcomer on join so their subtitles line up
 * with the rest of the room from the first frame.
 */
async function emitSubtitleSettings(socket: Socket, slug: string): Promise<void> {
  const room = await Room.findBy('slug', slug)
  if (!room) return
  socket.emit('subtitle_settings_changed', {
    offset: room.subtitleOffset ?? 0,
    weight: room.subtitleWeight ?? 500,
    size: room.subtitleSize ?? 28,
  })
}

/**
 * Central buffer-watchdog logic. Called whenever the buffer map for a
 * room changes — by a `buffer_state` event, or by a socket disconnect.
 *
 * - If any viewer is buffering and the room is playing → pause for
 *   everyone and flag this as our auto-pause.
 * - If the buffer is empty and we're the one who paused → auto-resume.
 *
 * Always re-broadcasts `wait_state` so the banner reflects reality.
 */
function evaluateBufferGate(server: Server, slug: string): void {
  const state = rooms.get(slug)
  if (!state) {
    broadcastWaitState(server, slug)
    return
  }

  const someoneBuffering = (roomBuffering.get(slug)?.size ?? 0) > 0

  if (someoneBuffering && state.isPlaying && !state.autoPausedForBuffering) {
    /* Freeze playback right where it is so nobody runs further ahead
       while the slow viewer is loading. */
    state.currentTime = effectiveTime(state)
    state.isPlaying = false
    state.autoPausedForBuffering = true
    state.lastUpdated = Date.now()

    server.to(slug).emit('sync', {
      isPlaying: state.isPlaying,
      currentTime: state.currentTime,
      playbackRate: state.playbackRate,
      serverTime: Date.now(),
    })
  } else if (!someoneBuffering && state.autoPausedForBuffering) {
    /* Everyone is ready again — release the auto-pause we set earlier. */
    state.isPlaying = true
    state.autoPausedForBuffering = false
    state.lastUpdated = Date.now()

    server.to(slug).emit('sync', {
      isPlaying: state.isPlaying,
      currentTime: state.currentTime,
      playbackRate: state.playbackRate,
      serverTime: Date.now(),
    })
  }

  broadcastWaitState(server, slug)
}

/*
 * Live talk: who has an open mic per room (socket id → name), so somebody who
 * joins mid-talk still gets `live_start` and can play the frames that follow.
 */
const liveTalkers = new Map<string, Map<string, string>>()
/** Per-socket frame budget (frames per second window). */
const liveRate = new Map<string, { windowStart: number; count: number }>()
const LIVE_MAX_FRAME_BYTES = 8192
const LIVE_MAX_FRAMES_PER_SEC = 80
/**
 * A listener whose connection already has this many packets waiting (~0.5 s
 * of talk) skips frames until it catches up, so the talk stays live.
 */
const LIVE_MAX_QUEUED = 12

/**
 * Sends one live frame to everybody else in the room. Not `volatile`:
 * socket.io drops a volatile packet whenever the listener's transport is
 * still writing the previous one, which cut frames out all the time (heard
 * as choppy voice). Each frame is delivered instead; only a listener that
 * has fallen far behind skips frames.
 */
function relayLiveFrame(sender: Socket, slug: string, payload: { id: string; data: unknown }) {
  const members = io?.sockets.adapter.rooms.get(slug)
  if (!members) return
  for (const id of members) {
    if (id === sender.id) continue
    const listener = io!.sockets.sockets.get(id)
    if (!listener) continue
    const queued = (listener.conn as unknown as { writeBuffer?: unknown[] }).writeBuffer?.length ?? 0
    if (queued > LIVE_MAX_QUEUED) continue
    listener.compress(false).emit('live_frame', payload)
  }
}

function liveTalkersList(slug: string): Array<{ id: string; name: string }> {
  return [...(liveTalkers.get(slug) ?? new Map()).entries()].map(([id, name]) => ({ id, name }))
}

/** Close this socket's live mic in `slug` (if open) and tell the room. */
function endLiveTalk(socket: Socket, slug: string): void {
  const talkers = liveTalkers.get(slug)
  if (!talkers?.delete(socket.id)) return
  if (talkers.size === 0) liveTalkers.delete(slug)
  socket.to(slug).emit('live_end', { id: socket.id })
}

/**
 * Takes a socket out of the room it is watching: presence, buffering gate and
 * viewer count are updated for everyone left. Used by `leave_room` and when a
 * user loses access (removed from the group, room moved, blocked).
 */
function leaveCurrentRoom(server: Server, socket: Socket): void {
  const slug = socket.data.roomSlug
  if (typeof slug !== 'string' || !socket.rooms.has(slug)) return

  /* Close any in-flight voice burst for listeners. */
  socket.to(slug).emit('voice_end', { id: socket.id })
  endLiveTalk(socket, slug)
  endCamera(server, socket, slug)
  /* Drop any lingering "is writing…" bubble this socket left behind. */
  socket.to(slug).emit('typing', { id: socket.id, name: '', typing: false })

  removeRoomUser(slug, socket.id)
  clearBuffering(slug, socket.id)
  if (lowerHand(slug, socket.id)) server.to(slug).emit('hands', { users: handsList(slug) })
  socket.leave(slug)
  socket.data.roomSlug = undefined
  mediaOnLeave(server, socket, slug)

  const state = rooms.get(slug)
  if (state) {
    state.viewerCount = Math.max(0, state.viewerCount - 1)
    if (state.viewerCount === 0) {
      /* Freeze the position instead of zeroing it, so re-opening the room
         within the grace window resumes where they left off. */
      parkRoom(slug, state)
    }
    broadcastViewerCount(server, slug, state.viewerCount)
  }
  if (rooms.has(slug)) broadcastRoomUsers(server, slug)
  evaluateBufferGate(server, slug)
  evaluateReady(server, slug)
}

/**
 * Wires up all event handlers for a freshly connected socket.
 */
function registerHandlers(server: Server, socket: Socket) {
  registerCameraHandlers(server, socket, (slug) => (liveTalkers.get(slug)?.size ?? 0) > 0)
  registerMediaHandlers(server, socket)

  /**
   * A home-page client subscribing to live viewer counts.
   */
  socket.on('set_name', (payload: { name?: unknown }) => {
    const name =
      typeof payload?.name === 'string' && payload.name.trim().length > 0
        ? payload.name.trim().slice(0, 30)
        : 'Anonymous'
    socket.data.displayName = name
    const slug = socket.data.roomSlug
    if (typeof slug === 'string' && slug.length > 0) {
      addRoomUser(slug, socket, name)
      broadcastRoomUsers(server, slug)
    }
  })

  socket.on('join_home', async () => {
    const userId = socket.data.userId
    if (typeof userId !== 'number') {
      // Legacy open mode: every room's counts, exactly as before accounts.
      socket.join(HOME_CHANNEL)
      socket.emit('viewer_counts', { counts: viewerCountSnapshot() })
      return
    }
    const groups = await userGroupIds(userId)
    for (const g of groups) socket.join(homeOf(g))
    const counts: Record<string, number> = {}
    for (const [slug, state] of rooms) {
      const g = await roomGroupId(slug)
      if (g !== null && groups.has(g)) counts[slug] = state.viewerCount
    }
    socket.emit('viewer_counts', { counts })
  })

  /**
   * A client entering a room. We add the socket to the Socket.io room, send
   * it the current master state, and broadcast the bumped viewer count.
   */
  socket.on('join_room', async (payload: JoinRoomPayload) => {
    const slug = payload?.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    /* Only members of the room's group may join. Legacy open mode (no user,
       sign-in not enforced) keeps the old behaviour. */
    const userId = socket.data.userId
    if (typeof userId === 'number') {
      const groupId = await roomGroupId(slug)
      if (!(await isMember(userId, groupId))) {
        socket.emit('room_access_denied', { slug })
        return
      }
    } else if (authEnforced()) {
      socket.emit('room_access_denied', { slug })
      return
    }

    /**
     * Guard against double-counting: a client may re-emit `join_room` (for
     * example after clearing the autoplay gate) and must not be counted
     * twice for the same socket.
     */
    /* Who may control playback — loaded before the socket can send controls. */
    const host = await hostInfo(slug)

    /* One room per socket: leave the previous one first, so losing access to
       it (removed from its group, room moved) really takes the socket out. */
    const previous = socket.data.roomSlug
    if (typeof previous === 'string' && previous !== slug) leaveCurrentRoom(server, socket)

    const alreadyInRoom = socket.rooms.has(slug)
    socket.join(slug)
    socket.data.roomSlug = slug
    socket.data.joinedAt = Date.now()
    /* A viewer (re)joined — keep the room's frozen position alive. */
    cancelRoomCleanup(slug)

    const state = getRoomState(slug)
    if (!alreadyInRoom) {
      state.viewerCount += 1
    }

    socket.emit('sync', {
      isPlaying: state.isPlaying,
      currentTime: effectiveTime(state),
      playbackRate: state.playbackRate,
      serverTime: Date.now(),
    })

    /* Hand the newcomer the recent chat backlog. */
    socket.emit('chat_history', { messages: getChatHistory(slug) })

    /* Show them who (if anyone) is currently holding the room paused. */
    socket.emit('wait_state', { users: bufferingList(slug) })

    /* Hands currently raised in the room. */
    socket.emit('hands', { users: handsList(slug) })

    /* The host and what every member may do. */
    socket.emit('room_host', hostPayload(host))

    /* Open live mics, so a late joiner hears the talk already in progress. */
    socket.emit('live_talkers', { items: liveTalkersList(slug) })

    /* Cameras now on, and whether cameras are allowed on this site. */
    socket.emit('cam_list', cameraListPayload(slug))

    /* Where this room's cameras and live voice go now (a media helper or here). */
    mediaOnJoin(server, socket, slug, payload?.media === 1)

    /* A running ready check. */
    const ready = readyPayload(slug)
    if (ready) socket.emit('ready_check', ready)

    /* First viewer of a room that starts fresh: offer where the group stopped. */
    if (!alreadyInRoom && state.viewerCount === 1 && !state.isPlaying && state.currentTime < 5) {
      const saved = await Room.findBy('slug', slug)
      const position = Number(saved?.lastPosition ?? 0)
      if (saved && position > 60 && saved.roomType !== 'tv' && saved.roomType !== 'external') {
        socket.emit('resume_offer', { position })
      }
    }

    /* Seed the newcomer with the room's shared subtitle settings so their
       timing offset / weight / size match everyone else immediately. */
    void emitSubtitleSettings(socket, slug)

    if (!alreadyInRoom) {
      broadcastViewerCount(server, slug, state.viewerCount)
    }

    /* Register user in presence tracking and broadcast list. */
    const displayName: string =
      typeof socket.data.displayName === 'string' && socket.data.displayName.length > 0
        ? socket.data.displayName
        : 'Anonymous'
    addRoomUser(slug, socket, displayName)
    broadcastRoomUsers(server, slug)

    /* The watch log: this user watched what the room plays now. */
    if (!alreadyInRoom) void recordWatch(slug, [userId])
  })

  /**
   * A playback control action. We update the master state and relay a `sync`
   * to every *other* client in the room (never back to the sender).
   */
  socket.on('control', (payload: ControlPayload) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    const action = payload?.action
    if (action !== 'play' && action !== 'pause' && action !== 'seek' && action !== 'rate') {
      return
    }

    const state = getRoomState(slug)

    /* Host-only room: put the sender's player back and say why. */
    if (!mayControl(socket, slug)) {
      socket.emit('sync', {
        isPlaying: state.isPlaying,
        currentTime: effectiveTime(state),
        playbackRate: state.playbackRate,
        serverTime: Date.now(),
      })
      socket.emit('control_denied', { reason: 'host_only' })
      return
    }

    if (action === 'rate') {
      const rate = Number(payload?.rate)
      if (!Number.isFinite(rate) || rate < 0.25 || rate > 4) return
      /**
       * Bring `currentTime` up to date *before* changing the rate, so the
       * stretch of time played at the old rate isn't retroactively measured
       * at the new one.
       */
      state.currentTime = effectiveTime(state)
      state.lastUpdated = Date.now()
      state.playbackRate = Math.round(rate * 100) / 100

      server.to(slug).emit('rate_changed', {
        playbackRate: state.playbackRate,
        currentTime: state.currentTime,
        isPlaying: state.isPlaying,
        serverTime: Date.now(),
      })
      return
    }

    const currentTime = Number(payload?.currentTime)
    if (!Number.isFinite(currentTime)) return

    /**
     * Ignore a just-joined client's stale autoplay/seek echo. A fresh client's
     * player fires play/seek at ~0 before it has applied the room's position,
     * which would otherwise drag everyone back to the start. Within a short
     * grace window after join, reject any control that moves the room
     * significantly backward; genuine controls (and anything after the window)
     * pass through untouched.
     */
    const joinedAt = typeof socket.data.joinedAt === 'number' ? socket.data.joinedAt : 0
    if (
      Date.now() - joinedAt < JOIN_CONTROL_GRACE_MS &&
      effectiveTime(state) - Math.max(0, currentTime) > JOIN_BACKWARD_TOLERANCE
    ) {
      return
    }

    state.currentTime = Math.max(0, currentTime)
    state.lastUpdated = Date.now()
    if (action === 'play') state.isPlaying = true
    else if (action === 'pause') state.isPlaying = false
    // `seek` keeps the existing play/pause status.

    /**
     * Any explicit user control beats the buffer-watchdog — clear the
     * flag so a subsequent buffer-clear doesn't auto-resume on top of
     * the user's choice (e.g. they manually paused while loading).
     */
    state.autoPausedForBuffering = false
    if (action === 'play' || action === 'seek') positionTouched.add(slug)
    savePosition(slug, state.currentTime, action === 'pause')

    socket.to(slug).emit('sync', {
      isPlaying: state.isPlaying,
      currentTime: state.currentTime,
      playbackRate: state.playbackRate,
      serverTime: Date.now(),
    })
  })

  /**
   * Buffer-state report from a client. Drives the "wait for slow
   * viewers" auto-pause. Clients should send `{ buffering: true }`
   * after a stall persists for ~1.5s, and `{ buffering: false }` the
   * moment playback recovers (or the user manually pauses).
   */
  socket.on('buffer_state', (payload: BufferStatePayload) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    const name =
      typeof socket.data.displayName === 'string' && socket.data.displayName.length > 0
        ? socket.data.displayName
        : 'Anonymous'

    /* Host-only rooms: only a host's buffering may hold the room paused —
       otherwise a viewer could freeze playback they may not control. */
    if (payload?.buffering === true && mayControl(socket, slug)) {
      markBuffering(slug, socket.id, name)
    } else {
      clearBuffering(slug, socket.id)
    }

    evaluateBufferGate(server, slug)
  })

  /**
   * A chat message inside a room. Trimmed, capped, and rate-limited per
   * socket so a runaway client cannot flood everyone else. The message is
   * appended to the room's ring buffer and broadcast to every participant
   * — including the sender, so all clients render messages through the
   * same code path and see the server-stamped id and timestamp.
   */
  socket.on('chat', (payload: ChatPayload) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    const raw = typeof payload?.text === 'string' ? payload.text : ''
    const text = raw.replace(/\s+/g, ' ').trim().slice(0, chatMaxLength())
    if (!text) return

    const clientId =
      typeof payload?.clientId === 'string' && payload.clientId.length > 0
        ? payload.clientId.slice(0, 64)
        : undefined

    /**
     * Idempotency: a client on a flaky connection re-sends queued messages
     * after it reconnects. If we've already stored this nonce, the first send
     * got through and only the sender's echo was lost — re-broadcast the stored
     * copy so it can confirm, and never store a duplicate. This also means a
     * retry is *not* charged against the rate limit.
     */
    if (clientId) {
      const existing = roomChats.get(slug)?.find((m) => m.clientId === clientId)
      if (existing) {
        server.to(slug).emit('chat', existing)
        return
      }
    }

    if (!withinChatRate(socket.id)) {
      socket.emit('chat_throttled', { retryAfter: chatRateWindowMs(), clientId })
      return
    }

    /* The assistant's answer (made on the asker's phone) is shown as Moby's. */
    const asBot = payload?.bot === 'moby'
    const senderId = !asBot && typeof socket.data.userId === 'number' ? socket.data.userId : null
    const name = asBot
      ? BOT_NAME
      : typeof socket.data.displayName === 'string' && socket.data.displayName.length > 0
        ? socket.data.displayName
        : 'Anonymous'

    const quote = chatQuote(slug, payload?.replyTo)
    const mentions = asBot ? [] : chatMentions(slug, payload?.mentions)
    const message: ChatMessage = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      text,
      ts: Date.now(),
      clientId,
      userId: senderId,
      ...(asBot ? { bot: true } : {}),
      ...(quote ? { replyTo: quote } : {}),
      ...(mentions.length ? { mentions } : {}),
    }
    pushChatMessage(slug, message)
    server.to(slug).emit('chat', message)

    /* Keep it for replay at this movie time (text only — voice clips are not stored). */
    void recordRoomEvent(slug, {
      userId: senderId,
      name,
      kind: 'chat',
      body: text,
      videoTime: effectiveTime(getRoomState(slug)),
    })
  })

  /**
   * Change the embed URL of an `external` room — used for things like
   * jumping to the next episode of a series. Persists the new URL on the
   * room row, resets the master playback state (the next episode always
   * starts fresh from 0, paused), and broadcasts the change to everyone in
   * the room so each iframe is reloaded against the new source.
   */
  socket.on('change_source', async (payload: { url?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    if (!mayControl(socket, slug)) {
      socket.emit('control_denied', { reason: 'host_only' })
      return
    }

    const raw = payload?.url
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return

    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return

    const room = await Room.findBy('slug', slug)
    if (!room || room.roomType !== 'external') return

    /**
     * Switching source clears any previous subtitle — the cues no longer
     * match the content. Remove the file from disk first, then null the
     * column so the controller's `uploadSubtitle` cleanup sees it empty.
     */
    if (room.subtitleFilename) {
      try {
        await unlink(app.makePath('storage/subtitles', basename(room.subtitleFilename)))
      } catch {
        /* file already gone — nothing to clean up */
      }
    }
    room.externalUrl = raw
    room.subtitleFilename = null
    /* The previous timing offset belonged to the old subtitle/content. */
    room.subtitleOffset = 0
    await room.save()

    const state = getRoomState(slug)
    state.isPlaying = false
    state.currentTime = 0
    state.lastUpdated = Date.now()
    state.playbackRate = 1
    /* Switching source wipes chat — context no longer applies. */
    roomChats.delete(slug)
    /* …and the stored replay events, which belonged to the old video. */
    void clearRoomEvents(room.id)

    server.to(slug).emit('source_changed', {
      url: raw,
      isPlaying: false,
      currentTime: 0,
      playbackRate: 1,
      serverTime: Date.now(),
    })
    server.to(slug).emit('chat_history', { messages: [] })
    server.to(slug).emit('subtitle_settings_changed', {
      offset: 0,
      weight: room.subtitleWeight ?? 500,
      size: room.subtitleSize ?? 28,
    })
  })

  /**
   * Update the room's shared subtitle settings — the timing offset (to fix a
   * subtitle that runs ahead of or behind the scene), the text weight and the
   * size. Members with the `subtitles` privilege may change them; the values
   * are clamped, persisted on the room row so late joiners inherit
   * them, and broadcast to everyone (including the sender) so all clients
   * converge on the same look. Only the provided fields are touched.
   */
  socket.on(
    'set_subtitle_settings',
    async (payload: { offset?: unknown; weight?: unknown; size?: unknown }) => {
      const slug = socket.data.roomSlug
      if (typeof slug !== 'string' || slug.length === 0) return

      if (!mayDo(socket, slug, 'subtitles')) {
        socket.emit('control_denied', { reason: 'no_permission' })
        return
      }
      const room = await Room.findBy('slug', slug)
      if (!room) return

      if (Number.isFinite(Number(payload?.offset))) {
        room.subtitleOffset =
          Math.round(clamp(Number(payload.offset), SUBTITLE_OFFSET_MIN, SUBTITLE_OFFSET_MAX) * 10) /
          10
      }
      if (Number.isFinite(Number(payload?.weight))) {
        room.subtitleWeight = Math.round(
          clamp(Number(payload.weight), SUBTITLE_WEIGHT_MIN, SUBTITLE_WEIGHT_MAX)
        )
      }
      if (Number.isFinite(Number(payload?.size))) {
        room.subtitleSize = Math.round(
          clamp(Number(payload.size), SUBTITLE_SIZE_MIN, SUBTITLE_SIZE_MAX)
        )
      }
      await room.save()

      server.to(slug).emit('subtitle_settings_changed', {
        offset: room.subtitleOffset,
        weight: room.subtitleWeight,
        size: room.subtitleSize,
      })
    }
  )

  /**
   * Manual realignment for external (iframe) rooms. Cross-origin embeds
   * play autonomously, so the room clock and the actual frame on screen
   * drift over time and there is no way to read the embed's real position
   * from outside its origin. Pressing the "Resync" button asks every
   * client in the room (including the sender) to reload its iframe at the
   * authoritative time, bringing everyone back in lockstep at the cost of
   * one short reload each.
   */
  socket.on('force_resync', () => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    if (!mayControl(socket, slug)) {
      socket.emit('control_denied', { reason: 'host_only' })
      return
    }

    const state = getRoomState(slug)
    server.to(slug).emit('force_resync', {
      isPlaying: state.isPlaying,
      currentTime: effectiveTime(state),
      playbackRate: state.playbackRate,
      serverTime: Date.now(),
    })
  })

  /*
   * --------------------------------------------------------------------
   * Push-to-talk voice relay
   * --------------------------------------------------------------------
   * The server performs no audio mixing: it simply forwards a speaker's
   * encoded microphone audio to everyone else in the same room. A talk
   * burst is bracketed by `voice_start` / `voice_end`, with `voice_chunk`
   * carrying the binary audio in between. Every relayed event is tagged
   * with the speaker's socket id so listeners can keep concurrent
   * speakers apart.
   */
  socket.on('voice_start', (payload: { mimeType?: unknown; clipId?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    const mimeType = typeof payload?.mimeType === 'string' ? payload.mimeType : ''
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : ''
    // `clipId` tags this talk burst so listeners can present it as a discrete
    // voice message and (later) ack it back to this sender as "opened".
    const clipId = typeof payload?.clipId === 'string' ? payload.clipId : ''
    socket.to(slug).emit('voice_start', { id: socket.id, mimeType, name, clipId })
  })

  socket.on('voice_chunk', (chunk: unknown) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    // Audio is already codec-compressed — deflating it again just burns CPU.
    socket.to(slug).compress(false).emit('voice_chunk', { id: socket.id, chunk })
  })

  socket.on('voice_end', (payload?: { clipId?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    const clipId = typeof payload?.clipId === 'string' ? payload.clipId : ''
    socket.to(slug).emit('voice_end', { id: socket.id, clipId })
  })

  /*
   * --------------------------------------------------------------------
   * Live talk (real-time, like a call)
   * --------------------------------------------------------------------
   * Separate from push-to-talk clips (`voice_*`) and voice messages. While a
   * mic is open the sender streams raw audio frames — PCM 16-bit little-endian,
   * mono, 16 kHz, ~40 ms each — and the server relays each frame immediately.
   * Every frame is delivered; a listener that falls far behind skips frames
   * instead of queueing them, so the talk stays live (relayLiveFrame).
   */
  socket.on('live_start', async () => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0 || !socket.rooms.has(slug)) return
    /* On a media helper the talk goes there; the member was just told where. */
    const mainBusy = () => (liveTalkers.get(slug)?.size ?? 0) > 0 || roomHasCameras(slug)
    if (await useMediaHelper(server, socket, slug, mainBusy)) return
    if (!socket.rooms.has(slug)) return
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : ''
    let talkers = liveTalkers.get(slug)
    if (!talkers) {
      talkers = new Map()
      liveTalkers.set(slug, talkers)
    }
    talkers.set(socket.id, name)
    socket.to(slug).emit('live_start', { id: socket.id, name })
  })

  socket.on('live_frame', (frame: unknown) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    if (!liveTalkers.get(slug)?.has(socket.id)) return
    const size =
      frame instanceof ArrayBuffer ? frame.byteLength : ArrayBuffer.isView(frame) ? frame.byteLength : -1
    if (size <= 0 || size > LIVE_MAX_FRAME_BYTES) return
    const now = Date.now()
    const rate = liveRate.get(socket.id)
    if (!rate || now - rate.windowStart >= 1000) liveRate.set(socket.id, { windowStart: now, count: 1 })
    else if (++rate.count > LIVE_MAX_FRAMES_PER_SEC) return
    relayLiveFrame(socket, slug, { id: socket.id, data: frame })
  })

  socket.on('live_end', () => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    endLiveTalk(socket, slug)
  })

  /*
   * A listener opened (played) a voice message. Relay a read receipt back to the
   * room tagged with the original `clipId`, so the sender's bubble can flip to
   * "read" once anyone in the room has listened.
   */
  socket.on('voice_read', (payload: { clipId?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    const clipId = typeof payload?.clipId === 'string' ? payload.clipId : ''
    if (clipId.length === 0) return
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : ''
    socket.to(slug).emit('voice_read', { id: socket.id, clipId, name })
  })

  socket.on('reaction', (payload: { emoji?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    const emoji = typeof payload?.emoji === 'string' ? payload.emoji : ''
    if (!emoji) return
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
    socket.to(slug).emit('reaction', { emoji, id: socket.id, name })

    /* Stored for replay at this movie time (rate-capped; the relay above is not). */
    if (emoji.length <= 32 && withinRate(reactionRecordRate, socket.id, 10_000, 20)) {
      void recordRoomEvent(slug, {
        userId: typeof socket.data.userId === 'number' ? socket.data.userId : null,
        name,
        kind: 'reaction',
        body: emoji,
        videoTime: effectiveTime(getRoomState(slug)),
      })
    }
  })

  /**
   * Soundboard: someone pressed a meme, so it should fire on every device in the
   * room at once. Only the clip *id* travels — the audio itself is fetched once
   * from `/api/memes/:id/download` and cached on device, so stutter-tapping
   * costs a few bytes per press rather than re-sending the sound.
   *
   * `seq` is the sender's own press counter, echoed back untouched. Receivers use
   * it to tell a genuine re-press apart from a duplicated delivery, which is what
   * makes the "fh fh fh" stutter reproduce faithfully on the other side.
   *
   * A throttled press is dropped silently: the presser already heard it locally,
   * and telling them off mid-stutter would be worse than the missing buzz.
   */
  socket.on('meme_play', (payload: { memeId?: unknown; seq?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return

    const memeId = Number(payload?.memeId)
    if (!Number.isFinite(memeId) || memeId <= 0) return
    if (!withinMemeRate(socket.id)) return

    const seq = Number.isFinite(Number(payload?.seq)) ? Number(payload?.seq) : 0
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
    socket.to(slug).emit('meme_play', { memeId, seq, id: socket.id, name })
  })

  /**
   * Ephemeral collaborative drawing over the video. The server performs no
   * persistence — it forwards each stroke segment to everyone else in the room
   * so the line appears as it's drawn and then fades on their side. Points are
   * normalized (0..1) against the sender's player box; a stroke is identified by
   * `strokeId` so a segment appends to the right line, and `done` marks its end.
   * Tagged with the sender's socket id + name (mirrors the `reaction` relay).
   */
  socket.on(
    'draw',
    (payload: { strokeId?: unknown; color?: unknown; points?: unknown; done?: unknown }) => {
      const slug = socket.data.roomSlug
      if (typeof slug !== 'string' || slug.length === 0) return

      const strokeId = typeof payload?.strokeId === 'string' ? payload.strokeId.slice(0, 64) : ''
      if (!strokeId) return
      const color = typeof payload?.color === 'string' ? payload.color.slice(0, 16) : '#ffffff'
      const done = payload?.done === true

      /* Accept a small batch of [x, y] pairs; clamp to the unit square and cap
         the count so a malicious client can't flood the room. */
      const raw = Array.isArray(payload?.points) ? payload.points : []
      const points: [number, number][] = []
      for (const p of raw.slice(0, 64)) {
        if (!Array.isArray(p) || p.length < 2) continue
        const x = Number(p[0])
        const y = Number(p[1])
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue
        points.push([clamp(x, 0, 1), clamp(y, 0, 1)])
      }
      if (points.length === 0 && !done) return

      const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
      socket.to(slug).emit('draw', { id: socket.id, name, strokeId, color, points, done })
    }
  )

  /**
   * Ready check. `ready_start` opens one (refused in a host-only room for a
   * non-host), `ready_answer {ready}` records this viewer's answer,
   * `ready_force` (starter only) starts playback now, `ready_cancel`
   * (starter only) drops it. Everyone gets `ready_check` updates and a final
   * `ready_done {started}`.
   */
  /**
   * Jump-scare cam. Whoever may control the room presses the button at the
   * scary moment: every viewer who turned the scare cam on takes one photo of
   * their own face and sends it back, and the server passes it on to the room.
   * Nothing is saved: a photo lives only in the viewers' apps, until they leave.
   */
  socket.on('scare_snap', () => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    if (!mayControl(socket, slug)) {
      socket.emit('control_denied', { reason: 'host_only' })
      return
    }
    // One snap every 10 s per room is plenty.
    if (!withinRate(scareSnapRate, slug, 10_000, 1)) return
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
    roomScare.set(slug, { id, at: Date.now(), sent: new Set() })
    const by = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
    server.to(slug).emit('scare_snap', { id, by, videoTime: effectiveTime(getRoomState(slug)) })
  })

  socket.on('scare_photo', (payload: { id?: unknown; image?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    const snap = roomScare.get(slug)
    if (!snap || payload?.id !== snap.id || Date.now() - snap.at > SCARE_WINDOW_MS) return
    const image = typeof payload?.image === 'string' ? payload.image : ''
    if (!image.startsWith('data:image/jpeg;base64,') || image.length > SCARE_PHOTO_MAX) return
    // One photo per viewer per snap.
    if (snap.sent.has(socket.id)) return
    snap.sent.add(socket.id)
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
    server.to(slug).emit('scare_photo', { id: snap.id, from: socket.id, name, image })
  })

  socket.on('ready_start', () => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0 || roomReady.has(slug)) return
    if (!mayControl(socket, slug)) {
      socket.emit('control_denied', { reason: 'host_only' })
      return
    }
    const byName = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
    const answers = new Map<string, boolean>([[socket.id, true]])
    const timer = setTimeout(() => endReady(server, slug, false), READY_TTL_MS)
    roomReady.set(slug, { by: socket.id, byName, answers, endsAt: Date.now() + READY_TTL_MS, timer })
    evaluateReady(server, slug)
  })

  socket.on('ready_answer', (payload: { ready?: unknown }) => {
    const slug = socket.data.roomSlug
    const check = typeof slug === 'string' ? roomReady.get(slug) : undefined
    if (!check || typeof slug !== 'string') return
    check.answers.set(socket.id, payload?.ready === true)
    evaluateReady(server, slug)
  })

  socket.on('ready_force', () => {
    const slug = socket.data.roomSlug
    const check = typeof slug === 'string' ? roomReady.get(slug) : undefined
    if (!check || typeof slug !== 'string' || check.by !== socket.id) return
    endReady(server, slug, true)
  })

  socket.on('ready_cancel', () => {
    const slug = socket.data.roomSlug
    const check = typeof slug === 'string' ? roomReady.get(slug) : undefined
    if (!check || typeof slug !== 'string' || check.by !== socket.id) return
    endReady(server, slug, false)
  })

  /**
   * Raise / lower a hand. Everyone in the room gets the updated list
   * (`hands`); when a hand goes up the others also get `hand_raised`, which
   * clients show as an alert with the person's name and picture.
   */
  socket.on('raise_hand', (payload: { up?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    if (!withinRate(handRateState, socket.id, 10_000, 6)) return
    const up = payload?.up === true
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
    const avatarUrl = typeof socket.data.avatarUrl === 'string' ? socket.data.avatarUrl : null
    if (up) {
      let inner = roomHands.get(slug)
      if (!inner) roomHands.set(slug, (inner = new Map()))
      if (inner.has(socket.id)) return
      inner.set(socket.id, { name, avatarUrl, at: Date.now() })
      socket.to(slug).emit('hand_raised', { id: socket.id, name, avatarUrl })
    } else if (!lowerHand(slug, socket.id)) {
      return
    }
    server.to(slug).emit('hands', { users: handsList(slug) })
  })

  /**
   * "X is writing…" indicator. Relayed to everyone else in the room; each client
   * shows the name briefly and auto-expires it, so a lost `typing:false` can
   * never leave the bubble stuck. Cleared explicitly on send, leave and
   * disconnect below.
   */
  socket.on('typing', (payload: { typing?: unknown }) => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || slug.length === 0) return
    const typing = payload?.typing === true
    const name = typeof socket.data.displayName === 'string' ? socket.data.displayName : 'Anonymous'
    socket.to(slug).emit('typing', { id: socket.id, name, typing })
  })

  /**
   * Explicit room exit. The web client leaves a room by unloading the page
   * (which fires `disconnecting`), but a native client keeps one long-lived
   * socket across screens — so it emits `leave_room` to drop its viewer slot
   * without tearing the whole connection down. Additive: existing clients that
   * never emit this are unaffected.
   */
  socket.on('leave_room', () => leaveCurrentRoom(server, socket))

  /**
   * `disconnecting` fires while `socket.rooms` is still populated, so we can
   * tell which room the socket was watching and decrement its count.
   */
  socket.on('disconnecting', () => {
    const slug = socket.data.roomSlug
    if (typeof slug !== 'string' || !socket.rooms.has(slug)) return

    /**
     * If the socket drops mid-broadcast, close its voice stream so every
     * listener can tear the playback pipeline down cleanly.
     */
    socket.to(slug).emit('voice_end', { id: socket.id })
    endLiveTalk(socket, slug)
    endCamera(server, socket, slug)
    liveRate.delete(socket.id)
    /* Clear any "is writing…" bubble so a disconnect mid-typing doesn't stick. */
    socket.to(slug).emit('typing', { id: socket.id, name: '', typing: false })

    /* Remove from presence tracking and broadcast updated list. */
    removeRoomUser(slug, socket.id)
    if (lowerHand(slug, socket.id)) socket.to(slug).emit('hands', { users: handsList(slug) })
    if (rooms.has(slug)) {
      broadcastRoomUsers(server, slug)
    }

    /**
     * Clear any pending buffering state this socket had and re-evaluate
     * the gate — if this was the last slow viewer, the room can resume.
     */
    clearBuffering(slug, socket.id)
    evaluateBufferGate(server, slug)
    /* After this handler the socket has left; re-check a ready check then. */
    setImmediate(() => evaluateReady(server, slug))

    const state = rooms.get(slug)
    if (!state) return

    state.viewerCount = Math.max(0, state.viewerCount - 1)

    /**
     * When the last viewer drops, *park* the room rather than zeroing it: its
     * position is frozen so a viewer who returns within the grace window (a
     * brief network drop, a reopened tab) resumes exactly where they were. A
     * full reset/cleanup runs only if the room stays empty past the window.
     */
    if (state.viewerCount === 0) {
      parkRoom(slug, state)
    }

    broadcastViewerCount(server, slug, state.viewerCount)
  })

  socket.on('disconnect', () => {
    /* The socket is out of its room now: a room left without cameras and mics lets its media helper go. */
    const lastSlug = socket.data.roomSlug
    if (typeof lastSlug === 'string' && lastSlug.length > 0) mediaOnLeave(server, socket, lastSlug)
    chatRateState.delete(socket.id)
    memeRateState.delete(socket.id)
    handRateState.delete(socket.id)
    reactionRecordRate.delete(socket.id)
    const uid = socket.data.userId
    if (typeof uid === 'number') {
      const set = userSockets.get(uid)
      set?.delete(socket.id)
      if (set && set.size === 0) userSockets.delete(uid)
    }
  })
}

/**
 * Attaches a Socket.io server to the given Node HTTP server and registers all
 * watch-party event handlers. Called once, from the Socket provider.
 */
export function boot(httpServer: HttpServer): Server {
  if (io) return io

  io = new Server(httpServer, {
    cors: { origin: '*' },
    /**
     * Compress frames at the WebSocket transport (permessage-deflate) rather
     * than per message in app code — short chat strings would only grow under
     * gzip-style headers, but the WS layer skips anything under `threshold` and
     * deflates the larger payloads (chat history backlog, long messages) for
     * free, transparently on both web and native clients. Binary voice audio is
     * already compressed, so its relay opts out below via `.compress(false)`.
     */
    perMessageDeflate: { threshold: 1024 },
  })

  /**
   * Handshake auth: the app passes its API token as `auth.token`. A valid,
   * non-blocked user is attached to the socket. Without a token the
   * connection is refused — unless sign-in is not enforced (rollout window),
   * where it continues in legacy open mode.
   */
  io.use(async (socket, next) => {
    try {
      const raw = socket.handshake.auth?.token
      if (typeof raw === 'string' && raw.length > 0) {
        const token = await User.accessTokens.verify(new Secret(raw))
        const user = token ? await User.find(token.tokenableId) : null
        if (!user) return next(new Error('unauthenticated'))
        if (user.isBlocked) return next(new Error('account_blocked'))
        socket.data.userId = user.id
        socket.data.displayName = user.displayName.slice(0, 30)
        socket.data.avatarUrl = user.avatarUrl
        // Settings → Devices: before the socket is counted as the user's.
        const device = await socketDeviceGate(socket.handshake, user.id)
        if (!device.ok) return next(new Error(device.error))
        socket.data.deviceKey = device.key
        let set = userSockets.get(user.id)
        if (!set) userSockets.set(user.id, (set = new Set()))
        set.add(socket.id)
        return next()
      }
      if (authEnforced()) return next(new Error('unauthenticated'))
      const device = await socketDeviceGate(socket.handshake, null)
      if (!device.ok) return next(new Error(device.error))
      socket.data.deviceKey = device.key
      return next()
    } catch {
      return next(new Error('unauthenticated'))
    }
  })

  io.on('connection', (socket) => registerHandlers(io as Server, socket))

  return io
}

/*
|--------------------------------------------------------------------------
| Access changes pushed from HTTP controllers / the admin panel
|--------------------------------------------------------------------------
*/

/** Records a room's group (on create) so its counts reach the right members. */
export function setRoomGroup(slug: string, groupId: number | null): void {
  roomGroups.set(slug, groupId)
}

/** Forgets a deleted room's group mapping. */
export function forgetRoomGroup(slug: string): void {
  roomGroups.delete(slug)
}

function socketsOf(userId: number): Socket[] {
  const ids = userSockets.get(userId)
  if (!io || !ids) return []
  return [...ids].map((id) => io!.sockets.sockets.get(id)).filter((s): s is Socket => !!s)
}

/**
 * The user lost access to a group (removed / left): every socket of theirs
 * watching a room of that group is taken out of it, and stops receiving the
 * group's viewer counts.
 */
export async function kickUserFromGroup(userId: number, groupId: number): Promise<void> {
  if (!io) return
  for (const socket of socketsOf(userId)) {
    socket.leave(homeOf(groupId))
    const slug = socket.data.roomSlug
    if (typeof slug === 'string' && (await roomGroupId(slug)) === groupId) {
      leaveCurrentRoom(io, socket)
      socket.emit('room_access_revoked', { slug })
    }
  }
}

/**
 * Drops the room connections of a device (blocked, or back to pending in
 * Admin → Devices). With no key: every connection that carries a device id,
 * for a change that touches many devices at once.
 */
export function disconnectDevices(key?: string): void {
  if (!io) return
  for (const socket of io.sockets.sockets.values()) {
    const k = socket.data.deviceKey
    if (typeof k !== 'string' || (key && k !== key)) continue
    socket.emit('device_blocked', {})
    socket.disconnect(true)
  }
}

/** Drops every connection of a user (blocked / signed out everywhere). */
export function disconnectUser(userId: number): void {
  for (const socket of socketsOf(userId)) {
    socket.emit('account_blocked', {})
    socket.disconnect(true)
  }
}

/**
 * A room moved to another group: tell the room, update the counts mapping,
 * and take out every viewer who is not a member of the new group.
 */
export async function roomMoved(slug: string, fromGroupId: number | null, toGroupId: number): Promise<void> {
  roomGroups.set(slug, toGroupId)
  if (!io) return
  io.to(slug).emit('room_moved', { slug, groupId: toGroupId })
  await refreshRoomHost(slug)
  const sockets = await io.in(slug).fetchSockets()
  for (const remote of sockets) {
    const socket = io.sockets.sockets.get(remote.id)
    if (!socket) continue
    const uid = socket.data.userId
    if (typeof uid === 'number' && !(await isMember(uid, toGroupId))) {
      leaveCurrentRoom(io, socket)
      socket.emit('room_access_revoked', { slug })
    }
  }
  // The old group's home listeners should stop seeing this room's count.
  if (fromGroupId !== null) io.to(homeOf(fromGroupId)).emit('viewer_count', { slug, count: 0 })
}

/*
|--------------------------------------------------------------------------
| Series rooms — switching episodes from HTTP
|--------------------------------------------------------------------------
*/

/** The room's live playback position, or null when it has no in-memory state. */
export function roomPosition(slug: string): number | null {
  const state = rooms.get(slug)
  return state ? effectiveTime(state) : null
}

/**
 * The room now plays another episode (its row is already saved): reset the
 * in-memory playback to the episode's saved position (paused) and tell
 * everyone. Clients learn it through the existing `source_changed` event (same
 * fields as `change_source`, plus episode fields) followed by a `sync`, the
 * new subtitle, and the new `episode_changed` event.
 */
export function episodeSwitched(
  slug: string,
  opts: {
    roomId: number
    episodeId: number
    title: string
    position: number
    videoFilename: string | null
    subtitleFilename: string | null
    subtitleWeight: number
    subtitleSize: number
  }
): void {
  setRoomEpisode(slug, opts.roomId, opts.episodeId)
  /* The watch log: everyone in the room now watches the new episode. */
  void recordWatch(slug, getRoomUsers(slug).map((u) => u.userId))
  positionSavedAt.delete(slug)
  roomBuffering.delete(slug)
  const position = Math.max(0, opts.position || 0)
  const state = rooms.get(slug)
  if (state) {
    state.isPlaying = false
    state.currentTime = position
    state.lastUpdated = Date.now()
    state.playbackRate = 1
    state.autoPausedForBuffering = false
  }
  if (!io) return
  if (roomReady.has(slug)) endReady(io, slug, false)

  const sync = { isPlaying: false, currentTime: position, playbackRate: 1, serverTime: Date.now() }
  io.to(slug).emit('source_changed', {
    url: opts.videoFilename ? `/video/${encodeURIComponent(opts.videoFilename)}` : '',
    ...sync,
    episodeId: opts.episodeId,
    title: opts.title,
    videoFilename: opts.videoFilename,
    subtitleFilename: opts.subtitleFilename,
  })
  io.to(slug).emit('sync', sync)
  io.to(slug).emit('wait_state', { users: [] })
  io.to(slug).emit('subtitle_changed', { filename: opts.subtitleFilename })
  io.to(slug).emit('subtitle_settings_changed', {
    offset: 0,
    weight: opts.subtitleWeight,
    size: opts.subtitleSize,
  })
  io.to(slug).emit('episode_changed', {
    episodeId: opts.episodeId,
    title: opts.title,
    videoFilename: opts.videoFilename,
    subtitleFilename: opts.subtitleFilename,
    currentTime: position,
  })
}

/**
 * An empty room got its video (or a room's video was replaced): viewers
 * reload the room. Its own event, not `source_changed` (that one carries a
 * new URL for external rooms and episodes).
 */
export function roomVideoReady(slug: string, roomType: string): void {
  // A different video (or none): playback starts over, paused at 0.
  positionSavedAt.delete(slug)
  roomBuffering.delete(slug)
  const state = rooms.get(slug)
  if (state) {
    state.isPlaying = false
    state.currentTime = 0
    state.lastUpdated = Date.now()
    state.playbackRate = 1
    state.autoPausedForBuffering = false
  }
  io?.to(slug).emit('room_video_ready', { roomType })
}

/**
 * Everyone in room [slug] is asked to open room [target] ("take everyone to
 * another room"). Each client opens it itself; a client that cannot (an older
 * app version) simply stays.
 */
export function transferRoom(slug: string, target: { slug: string; name: string }, by: string): void {
  io?.to(slug).emit('room_transfer', { slug: target.slug, name: target.name, by })
}

/**
 * A line in the room's chat from the room assistant (Moby), written by the
 * server itself (for example when it removed old videos).
 */
/** Rooms with someone inside and viewers connected, right now (Admin → Usage). */
export function liveTotals(): { rooms: number; viewers: number } {
  let rooms = 0
  let viewers = 0
  for (const users of roomUsers.values()) {
    if (users.size === 0) continue
    rooms++
    viewers += users.size
  }
  return { rooms, viewers }
}

/** One message the room still keeps, and the lines said last (for Moby). */
export function roomChatMessage(slug: string, id: string): ChatMessage | null {
  return roomChats.get(slug)?.find((m) => m.id === id) ?? null
}

export function roomChatTail(slug: string, count: number): ChatMessage[] {
  return (roomChats.get(slug) ?? []).slice(-count)
}

export function botSay(slug: string, text: string): void {
  const message: ChatMessage = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: BOT_NAME,
    text: text.slice(0, chatMaxLength()),
    ts: Date.now(),
    userId: null,
    bot: true,
  }
  pushChatMessage(slug, message)
  io?.to(slug).emit('chat', message)
}

/** The room's episode list changed (added / renamed / reordered / deleted). */
export function episodesChanged(slug: string): void {
  io?.to(slug).emit('episodes_changed', {})
}
