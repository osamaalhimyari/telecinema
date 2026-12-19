/*
|--------------------------------------------------------------------------
| TeleCinema media helper
|--------------------------------------------------------------------------
|
| A small, separate server that passes room cameras and live voice between
| the members of a room, so that traffic does not go through the main
| TeleCinema server. It keeps nothing: no database, no files but its own
| traffic counters.
|
| A member connects with a short-lived ticket the main server signs with the
| shared HELPER_KEY. The ticket says which room, who (the member's id on the
| main server and name) and the room's camera rules. The events are the same
| ones the main server relays when no media helper is used: cam_* and live_*.
|
| Node.js 20+, one package: socket.io.
|
*/

import http from 'node:http'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Server } from 'socket.io'

const VERSION = '1.0.0'
const HERE = dirname(fileURLToPath(import.meta.url))

// ---------------------------------------------------------------- config --

/** Reads KEY=value lines from `.env` next to this file (real env wins). */
function loadEnvFile() {
  const file = join(HERE, '.env')
  if (!existsSync(file)) return
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m || line.trim().startsWith('#')) continue
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2')
    if (process.env[m[1]] === undefined) process.env[m[1]] = value
  }
}
loadEnvFile()

const KEY = process.env.HELPER_KEY ?? ''
const MAIN_ORIGIN = (process.env.MAIN_ORIGIN ?? '').replace(/\/+$/, '')
const PORT = Number(process.env.PORT ?? 3410)
const DATA_DIR = resolve(HERE, process.env.DATA_DIR ?? 'data')

if (KEY.length < 32) {
  console.error('HELPER_KEY must be set and at least 32 characters long.')
  process.exit(1)
}

/** How old a signed order may be. */
const MAX_SKEW_MS = 5 * 60 * 1000
const MAX_BODY_BYTES = 16 * 1024

// Same limits as the main server's own relay.
const CAM_MAX_FRAME_BYTES = 64 * 1024
const CAM_MAX_FRAMES_PER_SEC = 40
const CAM_MAX_QUEUED = 4
const CAM_KEY_ASK_MS = 1000
const LIVE_MAX_FRAME_BYTES = 8192
const LIVE_MAX_FRAMES_PER_SEC = 80
const LIVE_MAX_QUEUED = 12

// ----------------------------------------------------------- signatures --

function hmac(text) {
  return createHmac('sha256', KEY).update(text).digest('hex')
}

function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  } catch {
    return false
  }
}

/** An order from the main server: HMAC over method, path, time and body hash. */
function validOrder(req, body) {
  const ts = Number(req.headers['x-helper-ts'])
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_SKEW_MS) return false
  const bodyHash = createHash('sha256').update(body).digest('hex')
  const expected = hmac(`${req.method}\n${req.url}\n${ts}\n${bodyHash}`)
  return sameHex(String(req.headers['x-helper-sig'] ?? ''), expected)
}

/**
 * A member's ticket: `base64url(json).hmac("t\n" + base64url(json))`.
 * Returns `{ slug, id, name, cams: { enabled, max } }` or null.
 */
function readTicket(raw) {
  if (typeof raw !== 'string' || raw.length > 2000) return null
  const dot = raw.lastIndexOf('.')
  if (dot <= 0) return null
  const body = raw.slice(0, dot)
  if (!sameHex(raw.slice(dot + 1), hmac(`t\n${body}`))) return null
  let t
  try {
    t = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!t || typeof t.slug !== 'string' || !t.slug || typeof t.id !== 'string' || !t.id) return null
  if (!Number.isFinite(t.exp) || t.exp * 1000 < Date.now()) return null
  const max = Number(t.cams?.max)
  return {
    slug: t.slug.slice(0, 120),
    id: t.id.slice(0, 64),
    name: typeof t.name === 'string' ? t.name.slice(0, 80) : '',
    cams: { enabled: t.cams?.enabled !== false, max: Number.isInteger(max) && max >= 1 && max <= 8 ? max : 4 },
  }
}

// --------------------------------------------------------------- traffic --

/** Bytes that came in from senders and went out to viewers. Kept in DATA_DIR/.stats.json. */
const STATS_FILE = join(DATA_DIR, '.stats.json')
const KEEP_DAYS = 90
const stats = {
  month: '',
  inMonth: 0,
  outMonth: 0,
  inTotal: 0,
  outTotal: 0,
  since: new Date().toISOString(),
  /** Per day (UTC), for the traffic chart: { 'YYYY-MM-DD': { in, out } }. */
  days: {},
}
let statsDirty = false

function rollMonth() {
  const m = new Date().toISOString().slice(0, 7)
  if (stats.month !== m) {
    stats.month = m
    stats.inMonth = 0
    stats.outMonth = 0
  }
}

function today() {
  const key = new Date().toISOString().slice(0, 10)
  let row = stats.days[key]
  if (!row) {
    row = stats.days[key] = { in: 0, out: 0 }
    const keys = Object.keys(stats.days).sort()
    for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete stats.days[old]
  }
  return row
}

/** Out bytes of the last seconds, to tell the main server how busy this helper is now. */
const RATE_WINDOW_SEC = 10
const rate = new Array(RATE_WINDOW_SEC).fill(0)
let rateSecond = Math.floor(Date.now() / 1000)

function rateSlot() {
  const now = Math.floor(Date.now() / 1000)
  for (let s = rateSecond + 1; s <= now && s - rateSecond <= RATE_WINDOW_SEC; s++) rate[s % RATE_WINDOW_SEC] = 0
  if (now - rateSecond > RATE_WINDOW_SEC) rate.fill(0)
  rateSecond = now
  return now % RATE_WINDOW_SEC
}

function bytesPerSec() {
  rateSlot()
  return Math.round(rate.reduce((a, b) => a + b, 0) / RATE_WINDOW_SEC)
}

function count(inBytes, outBytes) {
  rollMonth()
  const day = today()
  stats.inMonth += inBytes
  stats.inTotal += inBytes
  stats.outMonth += outBytes
  stats.outTotal += outBytes
  day.in += inBytes
  day.out += outBytes
  rate[rateSlot()] += outBytes
  statsDirty = true
}

function loadStats() {
  try {
    Object.assign(stats, JSON.parse(readFileSync(STATS_FILE, 'utf8')))
  } catch {}
  if (!stats.days || typeof stats.days !== 'object') stats.days = {}
  rollMonth()
}

function saveStats() {
  if (!statsDirty) return
  statsDirty = false
  try {
    writeFileSync(STATS_FILE, JSON.stringify(stats))
  } catch {}
}

// ------------------------------------------------------------ room state --
// Everything is keyed by the member's id on the main server (from the ticket),
// so the ids the apps see are the same with or without a media helper.

/** slug → member id → socket. */
const members = new Map()
/** slug → sender id → { name, width, height, rotation }. */
const cameras = new Map()
/** `slug|sender id` → viewer ids. */
const watchers = new Map()
/** `slug|sender id` → viewers that skipped frames and wait for a key frame. */
const waitingKey = new Map()
const keyAskedAt = new Map()
/** slug → talker id → name. */
const liveTalkers = new Map()
/** slug → { enabled, max }: the newest ticket's camera rules. */
const camRules = new Map()

const k = (slug, id) => `${slug}|${id}`

function int(v, min, max, fallback) {
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}

function byteSize(data) {
  if (data instanceof ArrayBuffer) return data.byteLength
  if (ArrayBuffer.isView(data)) return data.byteLength
  return -1
}

function queued(socket) {
  return socket.conn?.writeBuffer?.length ?? 0
}

function allowRate(socket, field, perSec) {
  const now = Date.now()
  const r = socket.data[field]
  if (!r || now - r.start >= 1000) {
    socket.data[field] = { start: now, count: 1 }
    return true
  }
  return ++r.count <= perSec
}

function cameraList(slug) {
  const rules = camRules.get(slug) ?? { enabled: true, max: 4 }
  const items = [...(cameras.get(slug) ?? new Map()).entries()].map(([id, c]) => ({ id, ...c }))
  return { enabled: rules.enabled, max: rules.max, items }
}

function askKey(slug, senderId) {
  const key = k(slug, senderId)
  const now = Date.now()
  if (now - (keyAskedAt.get(key) ?? 0) < CAM_KEY_ASK_MS) return
  keyAskedAt.set(key, now)
  members.get(slug)?.get(senderId)?.emit('cam_key')
}

function endCamera(socket) {
  const { slug, id } = socket.data
  const room = cameras.get(slug)
  if (room?.delete(id)) {
    if (room.size === 0) cameras.delete(slug)
    socket.to(slug).emit('cam_end', { id })
  }
  watchers.delete(k(slug, id))
  waitingKey.delete(k(slug, id))
  keyAskedAt.delete(k(slug, id))
  const prefix = `${slug}|`
  for (const [key, set] of watchers) if (key.startsWith(prefix)) set.delete(id)
  for (const [key, set] of waitingKey) if (key.startsWith(prefix)) set.delete(id)
}

function endLiveTalk(socket) {
  const { slug, id } = socket.data
  const talkers = liveTalkers.get(slug)
  if (!talkers?.delete(id)) return
  if (talkers.size === 0) liveTalkers.delete(slug)
  socket.to(slug).emit('live_end', { id })
}

function relayCamFrame(socket, key, data, size) {
  const { slug, id } = socket.data
  const viewers = watchers.get(k(slug, id))
  let sent = 0
  if (viewers?.size) {
    const room = members.get(slug)
    let waiting = waitingKey.get(k(slug, id))
    for (const viewerId of viewers) {
      const viewer = room?.get(viewerId)
      if (!viewer) {
        viewers.delete(viewerId)
        waiting?.delete(viewerId)
        continue
      }
      if (!key && waiting?.has(viewerId)) continue
      if (queued(viewer) > CAM_MAX_QUEUED) {
        if (!waiting) waitingKey.set(k(slug, id), (waiting = new Set()))
        waiting.add(viewerId)
        askKey(slug, id)
        continue
      }
      if (key) waiting?.delete(viewerId)
      viewer.compress(false).emit('cam_frame', { id, key, data })
      sent++
    }
  }
  count(size, size * sent)
}

function relayLiveFrame(socket, data, size) {
  const { slug, id } = socket.data
  let sent = 0
  for (const [otherId, listener] of members.get(slug) ?? []) {
    if (otherId === id) continue
    if (queued(listener) > LIVE_MAX_QUEUED) continue
    listener.compress(false).emit('live_frame', { id, data })
    sent++
  }
  count(size, size * sent)
}

function onConnection(socket) {
  const { slug, id } = socket.data
  let room = members.get(slug)
  if (!room) members.set(slug, (room = new Map()))
  // The same member connecting again replaces its older connection.
  const older = room.get(id)
  if (older && older !== socket) {
    older.data.replaced = true
    older.disconnect(true)
  }
  room.set(id, socket)
  socket.join(slug)
  socket.emit('live_talkers', {
    items: [...(liveTalkers.get(slug) ?? new Map()).entries()].map(([tid, name]) => ({ id: tid, name })),
  })
  socket.emit('cam_list', cameraList(slug))

  socket.on('cam_start', (payload) => {
    const rules = camRules.get(slug) ?? { enabled: true, max: 4 }
    if (!rules.enabled) return void socket.emit('cam_off')
    let cams = cameras.get(slug)
    if (!cams) cameras.set(slug, (cams = new Map()))
    if (!cams.has(id) && cams.size >= rules.max) return void socket.emit('cam_full', { max: rules.max })
    const info = {
      name: socket.data.name,
      width: int(payload?.width, 16, 1920, 320),
      height: int(payload?.height, 16, 1920, 240),
      rotation: [0, 90, 180, 270].includes(Number(payload?.rotation)) ? Number(payload?.rotation) : 0,
    }
    cams.set(id, info)
    socket.to(slug).emit('cam_start', { id, ...info })
  })

  socket.on('cam_frame', (payload) => {
    if (!cameras.get(slug)?.has(id)) return
    const size = byteSize(payload?.data)
    if (size <= 0 || size > CAM_MAX_FRAME_BYTES) return
    if (!allowRate(socket, 'camRate', CAM_MAX_FRAMES_PER_SEC)) return
    relayCamFrame(socket, payload?.key === true, payload.data, size)
  })

  socket.on('cam_watch', (payload) => {
    const cams = cameras.get(slug)
    const wanted = new Set(
      Array.isArray(payload?.ids) ? payload.ids.filter((x) => typeof x === 'string' && cams?.has(x) && x !== id) : []
    )
    const prefix = `${slug}|`
    for (const [key, set] of watchers) {
      if (key.startsWith(prefix) && !wanted.has(key.slice(prefix.length))) set.delete(id)
    }
    for (const senderId of wanted) {
      const key = k(slug, senderId)
      let set = watchers.get(key)
      if (!set) watchers.set(key, (set = new Set()))
      if (set.has(id)) continue
      set.add(id)
      // A new viewer can only start from a full frame.
      let waiting = waitingKey.get(key)
      if (!waiting) waitingKey.set(key, (waiting = new Set()))
      waiting.add(id)
      askKey(slug, senderId)
    }
  })

  socket.on('cam_key', (payload) => {
    const senderId = typeof payload?.id === 'string' ? payload.id : ''
    if (cameras.get(slug)?.has(senderId) && watchers.get(k(slug, senderId))?.has(id)) askKey(slug, senderId)
  })

  socket.on('cam_end', () => endCamera(socket))

  socket.on('live_start', () => {
    let talkers = liveTalkers.get(slug)
    if (!talkers) liveTalkers.set(slug, (talkers = new Map()))
    talkers.set(id, socket.data.name)
    socket.to(slug).emit('live_start', { id, name: socket.data.name })
  })

  socket.on('live_frame', (frame) => {
    if (!liveTalkers.get(slug)?.has(id)) return
    const size = byteSize(frame)
    if (size <= 0 || size > LIVE_MAX_FRAME_BYTES) return
    if (!allowRate(socket, 'liveRate', LIVE_MAX_FRAMES_PER_SEC)) return
    relayLiveFrame(socket, frame, size)
  })

  socket.on('live_end', () => endLiveTalk(socket))

  socket.on('disconnect', () => {
    // A newer connection of the same member took over: its state stays.
    if (socket.data.replaced) return
    endCamera(socket)
    endLiveTalk(socket)
    const now = members.get(slug)
    if (now?.get(id) === socket) now.delete(id)
    if (now && now.size === 0) {
      members.delete(slug)
      camRules.delete(slug)
    }
  })
}

// ---------------------------------------------------------------- server --

function send(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body_too_large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://helper')
  const path = url.pathname
  if (path === '/' && req.method === 'GET') return send(res, 200, { app: 'telecinema-media-helper' })

  let body
  try {
    body = await readBody(req)
  } catch {
    return send(res, 413, { error: 'body_too_large' })
  }
  if (!validOrder(req, body)) return send(res, 401, { error: 'bad_signature' })

  if (path === '/status' && req.method === 'GET') {
    let connections = 0
    for (const room of members.values()) connections += room.size
    return send(res, 200, {
      kind: 'media',
      version: VERSION,
      rooms: members.size,
      connections,
      bytesPerSec: bytesPerSec(),
      traffic: { ...stats, days: undefined },
      days: Object.entries(stats.days)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([day, d]) => ({ day, in: d.in, out: d.out })),
    })
  }

  // The main server moved a room away: drop its connections here.
  const close = /^\/rooms\/([^/]+)\/close$/.exec(path)
  if (close && req.method === 'POST') {
    const slug = decodeURIComponent(close[1])
    const room = members.get(slug)
    const closed = room?.size ?? 0
    for (const socket of [...(room?.values() ?? [])]) socket.disconnect(true)
    return send(res, 200, { closed })
  }

  return send(res, 404, { error: 'not_found' })
}

mkdirSync(DATA_DIR, { recursive: true })
loadStats()
setInterval(saveStats, 30_000).unref()

const server = http.createServer((req, res) => {
  // socket.io answers its own path itself.
  if ((req.url ?? '').startsWith('/socket.io/')) return
  handle(req, res).catch(() => {
    if (!res.headersSent) send(res, 500, { error: 'server_error' })
  })
})

const io = new Server(server, {
  transports: ['websocket'],
  maxHttpBufferSize: 256 * 1024,
  cors: MAIN_ORIGIN ? { origin: MAIN_ORIGIN } : undefined,
  // The website's origin must be the main site; the apps send no origin.
  allowRequest: (req, callback) => {
    const origin = req.headers.origin
    callback(null, !origin || !MAIN_ORIGIN || origin === MAIN_ORIGIN)
  },
})

io.use((socket, next) => {
  const ticket = readTicket(socket.handshake.auth?.ticket)
  if (!ticket) return next(new Error('bad_ticket'))
  socket.data.slug = ticket.slug
  socket.data.id = ticket.id
  socket.data.name = ticket.name
  camRules.set(ticket.slug, ticket.cams)
  next()
})
io.on('connection', onConnection)

function shutdown() {
  statsDirty = true
  saveStats()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

server.listen(PORT, () => {
  console.log(`TeleCinema media helper ${VERSION} listening on ${PORT}`)
})
