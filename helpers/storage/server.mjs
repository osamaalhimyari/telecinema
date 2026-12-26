/*
|--------------------------------------------------------------------------
| TeleCinema storage helper
|--------------------------------------------------------------------------
|
| A small, separate server that keeps room videos on its own disk so the main
| TeleCinema server does not have to. It only obeys orders signed with the
| shared HELPER_KEY: report its space, download a link, delete a file. Viewers
| load a stored video from it with a short-lived link the main server signs.
|
| No database, no packages: plain Node.js 20+.
|
*/

import http from 'node:http'
import https from 'node:https'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, rename, stat, statfs, unlink } from 'node:fs/promises'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { dirname, extname, join, resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const VERSION = '1.3.0'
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
const MAX_BYTES = Number(process.env.MAX_BYTES ?? 0)
const MAIN_ORIGIN = (process.env.MAIN_ORIGIN ?? '').replace(/\/+$/, '')
const PORT = Number(process.env.PORT ?? 3400)
const FILES_DIR = resolve(HERE, process.env.FILES_DIR ?? 'files')
/** Development only: lets a local test fetch from 127.0.0.1. Never set it in production. */
const ALLOW_PRIVATE = process.env.HELPER_ALLOW_PRIVATE === 'true'

if (KEY.length < 32) {
  console.error('HELPER_KEY must be set and at least 32 characters long.')
  process.exit(1)
}
if (!Number.isFinite(MAX_BYTES) || MAX_BYTES <= 0) {
  console.error('MAX_BYTES must be set to the number of bytes this helper may use.')
  process.exit(1)
}

/** How old a signed order may be. */
const MAX_SKEW_MS = 5 * 60 * 1000
const MAX_BODY_BYTES = 64 * 1024
const MAX_REDIRECTS = 5
/** Finished jobs stay readable this long, then are forgotten. */
const JOB_TTL_MS = 60 * 60 * 1000
/** Stored names are made here: 24 hex chars + a known extension. */
const FILE_NAME = /^[a-f0-9]{24}\.[a-z0-9]{2,5}$/
const DEFAULT_EXTENSIONS = ['mp4', 'm4v', 'webm', 'ogv', 'ogg', 'mov']

const CONTENT_TYPES = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
}
const EXT_BY_TYPE = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
}

// ----------------------------------------------------------- signatures --

function hmac(text) {
  return createHmac('sha256', KEY).update(text).digest('hex')
}

function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

/** An order from the main server: HMAC over method, path, time and body hash. */
function validOrder(req, body) {
  const ts = Number(req.headers['x-helper-ts'])
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_SKEW_MS) return false
  const bodyHash = createHash('sha256').update(body).digest('hex')
  const expected = hmac(`${req.method}\n${req.url}\n${ts}\n${bodyHash}`)
  return sameHex(String(req.headers['x-helper-sig'] ?? ''), expected)
}

/** A viewer's link: HMAC over the file name and its expiry (seconds). */
function validViewLink(name, exp, sig) {
  const e = Number(exp)
  if (!Number.isFinite(e) || e * 1000 < Date.now()) return false
  return sameHex(String(sig ?? ''), hmac(`v\n${name}\n${e}`))
}

// ------------------------------------------------------------- storage --

/**
 * Bytes promised to downloads that are still running: the announced size when
 * known, otherwise what has arrived so far. Keeps two parallel downloads from
 * both counting on the same free space.
 */
function reservedBytes() {
  let sum = 0
  for (const job of jobs.values()) {
    if (job.status === 'downloading') sum += Math.max(job.total ?? 0, job.bytes)
  }
  return sum
}

async function listFiles() {
  let names = []
  try {
    names = await readdir(FILES_DIR)
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    if (!FILE_NAME.test(name)) continue
    try {
      const info = await stat(join(FILES_DIR, name))
      if (info.isFile()) out.push({ name, size: info.size })
    } catch {}
  }
  return out
}

async function usedBytes() {
  return (await listFiles()).reduce((sum, f) => sum + f.size, 0)
}

/** Bytes running downloads still need to write (their partial files already take disk space). */
function stillToWrite() {
  let sum = 0
  for (const job of jobs.values()) {
    if (job.status === 'downloading') sum += Math.max(0, (job.total ?? 0) - job.bytes)
  }
  return sum
}

/** Free space the disk itself reports for FILES_DIR, or null when unknown. */
async function diskFreeBytes() {
  try {
    const info = await statfs(FILES_DIR)
    return Number(info.bavail) * Number(info.bsize)
  } catch {
    return null
  }
}

/**
 * Space left for new videos: the MAX_BYTES budget minus stored files and
 * running downloads, but never more than the disk really has free.
 */
async function spaceLeft(used) {
  const budget = MAX_BYTES - used - reservedBytes()
  const disk = await diskFreeBytes()
  const real = disk === null ? budget : Math.min(budget, disk - stillToWrite())
  return { free: Math.max(0, real), disk }
}

async function freeBytes() {
  return (await spaceLeft(await usedBytes())).free
}

/** On start no download is running, so every partial file is left over. */
async function sweepPartials() {
  try {
    for (const name of await readdir(FILES_DIR)) {
      if (name.startsWith('.part-')) await unlink(join(FILES_DIR, name)).catch(() => {})
    }
  } catch {}
}

// --------------------------------------------------------------- traffic --

/** Bytes sent to viewers and fetched from links, this month and in total. Kept in FILES_DIR/.stats.json. */
const STATS_FILE = join(FILES_DIR, '.stats.json')
const stats = {
  month: '',
  servedMonth: 0,
  downloadedMonth: 0,
  servedTotal: 0,
  downloadedTotal: 0,
  since: new Date().toISOString(),
  /** Per day (UTC), for the traffic chart: { 'YYYY-MM-DD': { served, downloaded } }. */
  days: {},
}
let statsDirty = false
/** How many days of traffic are kept for the chart. */
const KEEP_DAYS = 90

/** Today's row of the traffic chart; forgets days older than KEEP_DAYS. */
function today() {
  const key = new Date().toISOString().slice(0, 10)
  let row = stats.days[key]
  if (!row) {
    row = stats.days[key] = { served: 0, downloaded: 0 }
    const keys = Object.keys(stats.days).sort()
    for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete stats.days[old]
  }
  return row
}

function thisMonth() {
  return new Date().toISOString().slice(0, 7)
}

function rollMonth() {
  const m = thisMonth()
  if (stats.month !== m) {
    stats.month = m
    stats.servedMonth = 0
    stats.downloadedMonth = 0
    statsDirty = true
  }
}

/** Bytes sent to viewers in the last seconds, to show how busy this helper is now. */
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

function countServed(n) {
  rollMonth()
  stats.servedMonth += n
  stats.servedTotal += n
  today().served += n
  rate[rateSlot()] += n
  statsDirty = true
}

function countDownloaded(n) {
  rollMonth()
  stats.downloadedMonth += n
  stats.downloadedTotal += n
  today().downloaded += n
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

/** Sends part of a file to a viewer, counting the bytes that really went out. */
function sendFile(file, res, range) {
  const stream = range ? createReadStream(file, range) : createReadStream(file)
  stream.on('data', (chunk) => countServed(chunk.length))
  return pipeline(stream, res).catch(() => {})
}

// ------------------------------------------------------- safe fetching --

function isPrivateIp(ip) {
  let addr = ip.toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr)
  if (mapped) addr = mapped[1]
  if (isIP(addr) === 4) {
    const [a, b] = addr.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    )
  }
  return (
    addr === '::1' ||
    addr === '::' ||
    addr.startsWith('fe80:') ||
    addr.startsWith('fc') ||
    addr.startsWith('fd')
  )
}

async function assertPublicHost(url) {
  if (ALLOW_PRIVATE) return
  const host = url.hostname.replace(/^\[|\]$/g, '')
  let addresses
  if (isIP(host)) {
    addresses = [host]
  } else {
    try {
      addresses = (await lookup(host, { all: true })).map((e) => e.address)
    } catch {
      throw new Error('link_host_not_found')
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateIp)) throw new Error('link_private_address')
}

function parseHttpUrl(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error('link_invalid')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('link_invalid')
  return url
}

/** Follows redirects by hand, checking every hop, so no hop reaches a private address. */
async function openStream(initial, headers, signal) {
  let url = initial
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(url)
    const res = await new Promise((resolveRes, reject) => {
      const lib = url.protocol === 'https:' ? https : http
      const req = lib.get(
        url,
        { headers: { 'user-agent': 'TeleCinemaHelper/1.0', ...headers }, signal },
        resolveRes
      )
      req.on('error', reject)
    })
    const status = res.statusCode ?? 0
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume()
      url = parseHttpUrl(new URL(res.headers.location, url).toString())
      continue
    }
    if (status < 200 || status >= 300) {
      res.resume()
      throw new Error(`link_http_${status}`)
    }
    const len = Number.parseInt(res.headers['content-length'] ?? '', 10)
    return {
      stream: res,
      contentType: res.headers['content-type'] ?? null,
      contentLength: Number.isFinite(len) ? len : null,
      finalUrl: url,
    }
  }
  throw new Error('link_too_many_redirects')
}

function pickExtension(url, contentType, allowed) {
  const urlExt = extname(url.pathname).replace(/^\./, '').toLowerCase()
  if (allowed.includes(urlExt)) return urlExt
  const type = String(contentType ?? '').split(';')[0].trim().toLowerCase()
  const fromType = EXT_BY_TYPE[type] ?? (type.startsWith('video/') ? 'mp4' : '')
  return allowed.includes(fromType) ? fromType : ''
}

// ----------------------------------------------------------------- jobs --

/** @type {Map<string, any>} */
const jobs = new Map()

function forgetLater(id) {
  setTimeout(() => jobs.delete(id), JOB_TTL_MS).unref()
}

function jobView(id, job) {
  return {
    id,
    status: job.status,
    bytes: job.bytes,
    total: job.total,
    error: job.error,
    file: job.file,
  }
}

async function runJob(id, job, url, headers, limit, allowed) {
  const tmp = join(FILES_DIR, `.part-${id}`)
  try {
    await mkdir(FILES_DIR, { recursive: true })
    const opened = await openStream(url, headers, job.controller.signal)
    const ext = pickExtension(opened.finalUrl, opened.contentType, allowed)
    if (!ext) {
      opened.stream.resume()
      throw new Error('link_not_video')
    }
    // The space check runs against what is free now (this job's own bytes are 0 so far).
    const room = Math.min(limit, await freeBytes())
    if (opened.contentLength != null) {
      if (opened.contentLength > limit) {
        opened.stream.resume()
        throw new Error('file_too_large')
      }
      if (opened.contentLength > room) {
        opened.stream.resume()
        throw new Error('helper_full')
      }
      job.total = opened.contentLength
    }
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        job.bytes += chunk.length
        countDownloaded(chunk.length)
        if (job.bytes > limit) return cb(new Error('file_too_large'))
        if (job.bytes > room) return cb(new Error('helper_full'))
        cb(null, chunk)
      },
    })
    await pipeline(opened.stream, counter, createWriteStream(tmp))
    const name = `${randomBytes(12).toString('hex')}.${ext}`
    await rename(tmp, join(FILES_DIR, name))
    job.file = { name, size: job.bytes, type: CONTENT_TYPES[ext] ?? 'video/mp4' }
    job.status = 'done'
  } catch (error) {
    await unlink(tmp).catch(() => {})
    job.status = 'error'
    job.error = job.controller.signal.aborted
      ? 'canceled'
      : error instanceof Error && /^[a-z_0-9]+$/.test(error.message)
        ? error.message
        : 'download_failed'
  }
  forgetLater(id)
}

// --------------------------------------------------------------- server --

function send(res, status, data, extra = {}) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extra,
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body_too_large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function serveVideo(req, res, name, query) {
  const cors = MAIN_ORIGIN ? { 'access-control-allow-origin': MAIN_ORIGIN } : {}
  if (!FILE_NAME.test(name) || !validViewLink(name, query.get('exp'), query.get('sig'))) {
    return send(res, 404, { error: 'not_found' }, cors)
  }
  const file = join(FILES_DIR, name)
  let size
  try {
    const info = await stat(file)
    if (!info.isFile()) throw new Error()
    size = info.size
  } catch {
    return send(res, 404, { error: 'not_found' }, cors)
  }
  const type = CONTENT_TYPES[extname(name).slice(1)] ?? 'video/mp4'
  const base = {
    'content-type': type,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
    ...cors,
  }
  const range = req.headers.range
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
  if (!m) {
    res.writeHead(200, { ...base, 'content-length': size })
    if (req.method === 'HEAD') return res.end()
    return sendFile(file, res, null)
  }
  let start
  let end
  if (m[1] === '') {
    const suffix = Number(m[2])
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    res.writeHead(416, { ...base, 'content-range': `bytes */${size}` })
    return res.end()
  }
  res.writeHead(206, {
    ...base,
    'content-range': `bytes ${start}-${end}/${size}`,
    'content-length': end - start + 1,
  })
  if (req.method === 'HEAD') return res.end()
  return sendFile(file, res, { start, end })
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://helper')
  const path = url.pathname

  // Viewers: signed video links.
  const view = /^\/v\/([^/]+)$/.exec(path)
  if (view && (req.method === 'GET' || req.method === 'HEAD')) {
    return serveVideo(req, res, view[1], url.searchParams)
  }
  if (path === '/' && req.method === 'GET') return send(res, 200, { app: 'telecinema-helper' })

  // Everything else is an order from the main server.
  let body
  try {
    body = await readBody(req)
  } catch {
    return send(res, 413, { error: 'body_too_large' })
  }
  if (!validOrder(req, body)) return send(res, 401, { error: 'bad_signature' })

  if (path === '/status' && req.method === 'GET') {
    const files = await listFiles()
    const used = files.reduce((s, f) => s + f.size, 0)
    const running = [...jobs.values()].filter((j) => j.status === 'downloading').length
    const space = await spaceLeft(used)
    return send(res, 200, {
      version: VERSION,
      maxBytes: MAX_BYTES,
      usedBytes: used,
      freeBytes: space.free,
      diskFreeBytes: space.disk,
      files: files.length,
      running,
      bytesPerSec: bytesPerSec(),
      traffic: { ...stats, days: undefined },
      days: Object.entries(stats.days)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([day, d]) => ({ day, served: d.served, downloaded: d.downloaded })),
    })
  }

  if (path === '/files' && req.method === 'GET') return send(res, 200, { files: await listFiles() })

  const fileMatch = /^\/files\/([^/]+)$/.exec(path)
  if (fileMatch && req.method === 'DELETE') {
    const name = fileMatch[1]
    if (!FILE_NAME.test(name)) return send(res, 400, { error: 'bad_name' })
    await unlink(join(FILES_DIR, name)).catch(() => {})
    return send(res, 200, { deleted: true })
  }

  if (path === '/jobs' && req.method === 'POST') {
    let input
    try {
      input = JSON.parse(body.toString('utf8') || '{}')
    } catch {
      return send(res, 400, { error: 'bad_json' })
    }
    const id = String(input.id ?? '')
    if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) return send(res, 400, { error: 'bad_id' })
    if (jobs.has(id)) return send(res, 409, { error: 'job_exists' })
    let link
    try {
      link = parseHttpUrl(String(input.url ?? ''))
    } catch {
      return send(res, 400, { error: 'link_invalid' })
    }
    const limit = Number(input.maxBytes) > 0 ? Number(input.maxBytes) : MAX_BYTES
    const allowed = Array.isArray(input.extensions) && input.extensions.length
      ? input.extensions.map((e) => String(e).replace(/^\./, '').toLowerCase())
      : DEFAULT_EXTENSIONS
    const headers = {}
    if (input.headers && typeof input.headers === 'object') {
      for (const [k, v] of Object.entries(input.headers)) {
        if (/^[a-z-]{1,40}$/i.test(k) && typeof v === 'string' && v.length < 2000) headers[k] = v
      }
    }
    if ((await freeBytes()) <= 0) return send(res, 507, { error: 'helper_full' })
    const job = {
      status: 'downloading',
      bytes: 0,
      total: null,
      error: null,
      file: null,
      controller: new AbortController(),
    }
    jobs.set(id, job)
    void runJob(id, job, link, headers, limit, allowed)
    return send(res, 202, jobView(id, job))
  }

  const jobMatch = /^\/jobs\/([^/]+)$/.exec(path)
  if (jobMatch) {
    const id = jobMatch[1]
    const job = jobs.get(id)
    if (req.method === 'GET') {
      if (!job) return send(res, 404, { error: 'job_not_found' })
      return send(res, 200, jobView(id, job))
    }
    if (req.method === 'DELETE') {
      if (job && job.status === 'downloading') job.controller.abort()
      return send(res, 200, { canceled: true })
    }
  }

  return send(res, 404, { error: 'not_found' })
}

await mkdir(FILES_DIR, { recursive: true })
await sweepPartials()
loadStats()
setInterval(saveStats, 30_000).unref()
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    saveStats()
    process.exit(0)
  })
}

http
  .createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'server_error' })
      else res.destroy()
    })
  })
  .listen(PORT, () => {
    console.log(`TeleCinema storage helper ${VERSION} on port ${PORT}`)
  })
