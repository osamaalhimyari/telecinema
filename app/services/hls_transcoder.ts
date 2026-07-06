/*
|--------------------------------------------------------------------------
| HLS transcoder — seekable, adaptive multi-quality for file rooms
|--------------------------------------------------------------------------
|
| Turns a room's on-disk video (upload/download rooms, under storage/videos/)
| into a multi-bitrate HLS ladder that media_kit / libmpv plays and adapts
| across automatically. Output lives under storage/hls/<slug>/:
|
|     master.m3u8            ← the app opens this ("Auto" — client-side ABR)
|     v0/playlist.m3u8 + v0/seg_XXXXX.ts   (e.g. 480p)
|     v1/playlist.m3u8 + v1/seg_XXXXX.ts   (e.g. 240p)
|     meta.json                            (duration + ladder, internal)
|
| SEGMENT-ON-DEMAND (VOD), not live/event. On first play we probe the source's
| *real* duration once and write COMPLETE VOD playlists up front — every segment
| listed, with correct #EXTINF and a closing #EXT-X-ENDLIST. That gives the
| player a known total length (correct seek bar) and full random-access seeking.
| The actual encoding of a segment happens only when that segment is requested
| (see ensureSegment), so seeking to minute 60 transcodes just that 4s window
| instead of the whole movie — which is both fast and easy on a constrained host.
|
| Why not `-hls_playlist_type event` (the old approach): an event/live playlist
| has no ENDLIST and no total duration, so libmpv treats it as a live stream —
| the seek bar length grows as segments arrive (jittery, wrong minutes), seeking
| is disabled, and switching quality reopens at the start. VOD fixes all three.
|
| This is ADDITIVE: the existing /video/:filename progressive route is untouched,
| so older app builds that don't know about /hls keep working.
|
*/

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, rm, writeFile, readFile, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import app from '@adonisjs/core/services/app'

const nodeRequire = createRequire(import.meta.url)

/** Target segment length, seconds. Also the playlist TARGETDURATION. */
const SEG_SECONDS = 4

/**
 * The bitrate ladder, highest → lowest. Each rung is an independent x264 encode;
 * with segment-on-demand only the watched rung's requested segments are encoded,
 * so a rung costs CPU only when a viewer actually selects (or ABR picks) it.
 */
type Rung = { name: string; height: number; vbits: string; maxrate: string; bufsize: string }

const LADDER_4: Rung[] = [
  { name: '720p', height: 720, vbits: '3000k', maxrate: '3300k', bufsize: '6000k' },
  { name: '480p', height: 480, vbits: '1500k', maxrate: '1650k', bufsize: '3000k' },
  { name: '360p', height: 360, vbits: '800k', maxrate: '880k', bufsize: '1600k' },
  { name: '240p', height: 240, vbits: '400k', maxrate: '440k', bufsize: '800k' },
]

function ladder(): Rung[] {
  const n = Number(process.env.HLS_RENDITIONS)
  if (n === 4) return LADDER_4
  if (n === 3) return [LADDER_4[0], LADDER_4[1], LADDER_4[3]] // 720p / 480p / 240p
  if (n === 1) return [LADDER_4[2]] // single 360p — effectively no ladder
  // Default 2-rung ladder (480p / 240p). Light on a constrained/free host while
  // still adaptive. Bump via HLS_RENDITIONS=3|4 on real hardware.
  return [LADDER_4[1], LADDER_4[3]]
}

/** x264 speed/quality preset. `ultrafast` keeps on-demand encodes snappy on
 *  limited CPU; use e.g. HLS_PRESET=veryfast on stronger hardware. */
const PRESET = process.env.HLS_PRESET || 'ultrafast'

/* ----------------------------- CPU throttling -------------------------- */
/*
| Free / shared hosts suspend accounts that pin CPU. These caps keep the
| encoder from doing that. All are env-tunable so a stronger box can lift them.
*/

/** Max libx264 threads per encode. 1 = a segment encode uses a single core. */
const THREADS = Math.max(1, Number(process.env.HLS_THREADS) || 1)

/** Global cap on simultaneously-running ffmpeg encodes across ALL rooms. On a
 *  1-core free host you can realistically only encode one thing at a time.
 *  Requests beyond this queue (see acquireSlot). Raise via HLS_MAX_JOBS. */
const MAX_JOBS = Math.max(1, Number(process.env.HLS_MAX_JOBS) || 1)

/** How long a queued encode waits for a slot before giving up with a "busy"
 *  error (the controller turns this into a retryable 503). */
const QUEUE_TIMEOUT_MS = Math.max(1000, Number(process.env.HLS_QUEUE_TIMEOUT_MS) || 45000)

/** POSIX `nice` level (0–19) encodes run at, so they yield CPU to everything
 *  else and read as cooperative to the host's watchdog. '' disables. Windows
 *  (dev only) ignores it. */
const NICE = process.env.HLS_NICE ?? '19'

/* -------- global single-slot gate (queue encodes, don't pile up) ------- */

let activeJobs = 0
const slotWaiters: Array<() => void> = []

/** Acquire one of MAX_JOBS encode slots, or reject after QUEUE_TIMEOUT_MS. */
function acquireSlot(): Promise<void> {
  if (activeJobs < MAX_JOBS) {
    activeJobs++
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    const grant = () => {
      clearTimeout(timer)
      activeJobs++
      resolve()
    }
    const timer = setTimeout(() => {
      const i = slotWaiters.indexOf(grant)
      if (i >= 0) slotWaiters.splice(i, 1)
      const err = new Error('transcode queue busy') as Error & { code?: string }
      err.code = 'HLS_BUSY'
      reject(err)
    }, QUEUE_TIMEOUT_MS)
    slotWaiters.push(grant)
  })
}

/** Release an encode slot and hand it to the next queued request, if any. */
function releaseSlot(): void {
  if (activeJobs > 0) activeJobs--
  const next = slotWaiters.shift()
  if (next) next()
}

/* ------------------------------ ffmpeg bin ----------------------------- */

let ffmpegBinCache: string | undefined
function resolveFfmpegBin(): string {
  if (ffmpegBinCache !== undefined) return ffmpegBinCache
  if (process.env.FFMPEG_PATH) return (ffmpegBinCache = process.env.FFMPEG_PATH)
  try {
    // ffmpeg-static's module export is the absolute path to its bundled binary.
    const p = nodeRequire('ffmpeg-static') as string | null
    if (p && existsSync(p)) return (ffmpegBinCache = p)
  } catch {
    /* not installed — fall back to PATH */
  }
  return (ffmpegBinCache = 'ffmpeg')
}

/** Runs one ffmpeg invocation to completion behind the slot gate + nice, and
 *  rejects (with the tail of stderr) on non-zero exit. Tracks the process so a
 *  room deletion can kill an in-flight encode. */
async function runFfmpeg(slug: string, args: string[]): Promise<void> {
  const bin = resolveFfmpegBin()
  let cmd = bin
  let cmdArgs = args
  if (process.platform !== 'win32' && NICE !== '') {
    cmd = 'nice'
    cmdArgs = ['-n', NICE, bin, ...args]
  }

  await acquireSlot()
  let proc: ChildProcess
  try {
    proc = spawn(cmd, cmdArgs, { windowsHide: true })
  } catch (err) {
    releaseSlot()
    throw err
  }
  trackProc(slug, proc)

  let stderrTail = ''
  proc.stderr?.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-2000)
  })

  try {
    const code: number | null = await new Promise((resolve, reject) => {
      proc.on('error', reject)
      proc.on('exit', (c) => resolve(c))
    })
    if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${stderrTail}`)
  } finally {
    releaseSlot()
    untrackProc(slug, proc)
  }
}

/* --------------------------- per-slug bookkeeping ---------------------- */

interface HlsMeta {
  duration: number
  segCount: number
  rungs: Rung[]
  width: number
  height: number
}

const metaCache = new Map<string, HlsMeta>()
/** ensureHls calls in flight, keyed by slug (dedupe concurrent first plays). */
const building = new Map<string, Promise<void>>()
/** ensureSegment calls in flight, keyed by slug/v/seg (dedupe concurrent seeks). */
const segJobs = new Map<string, Promise<void>>()
/** Live ffmpeg processes per slug, so removeHls can kill them. */
const procsBySlug = new Map<string, Set<ChildProcess>>()

function trackProc(slug: string, proc: ChildProcess): void {
  let set = procsBySlug.get(slug)
  if (!set) procsBySlug.set(slug, (set = new Set()))
  set.add(proc)
}
function untrackProc(slug: string, proc: ChildProcess): void {
  const set = procsBySlug.get(slug)
  if (!set) return
  set.delete(proc)
  if (set.size === 0) procsBySlug.delete(slug)
}

/** Absolute path to a room's HLS output directory. */
export function hlsDir(slug: string): string {
  return app.makePath('storage/hls', slug)
}

/* ------------------------------- probing ------------------------------- */

/** Probes total duration (seconds) and video resolution via ffmpeg's own -i
 *  banner — no separate ffprobe binary needed (ffmpeg-static ships only ffmpeg).
 *  ffmpeg exits non-zero when given no output; we read stderr regardless. */
function probeSource(inputPath: string): Promise<{ duration: number; width: number; height: number }> {
  const bin = resolveFfmpegBin()
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-hide_banner', '-i', inputPath], { windowsHide: true })
    let err = ''
    p.stderr?.on('data', (d) => {
      err += d.toString()
    })
    p.on('error', reject)
    p.on('exit', () => {
      const dm = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
      if (!dm) return reject(new Error(`could not probe duration: ${err.slice(-500)}`))
      const duration = Number(dm[1]) * 3600 + Number(dm[2]) * 60 + parseFloat(dm[3])
      const rm2 = err.match(/Video:[^\n]*?[,\s](\d{2,5})x(\d{2,5})/)
      resolve({ duration, width: rm2 ? Number(rm2[1]) : 0, height: rm2 ? Number(rm2[2]) : 0 })
    })
  })
}

/* ---------------------------- playlist builders ------------------------ */

function buildMaster(rungs: Rung[], src: { width: number; height: number }): string {
  let s = '#EXTM3U\n#EXT-X-VERSION:3\n'
  rungs.forEach((r, i) => {
    const bandwidth = parseInt(r.vbits, 10) * 1000 + 128000 // video + ~128k audio
    let inf = `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth}`
    if (src.width && src.height) {
      // scale=-2 keeps aspect and forces an even width; mirror that here.
      const w = Math.max(2, Math.round((src.width * r.height) / src.height / 2) * 2)
      inf += `,RESOLUTION=${w}x${r.height}`
    }
    s += `${inf}\nv${i}/playlist.m3u8\n`
  })
  return s
}

function buildVariant(segDurations: number[]): string {
  let s = '#EXTM3U\n#EXT-X-VERSION:3\n'
  s += `#EXT-X-TARGETDURATION:${SEG_SECONDS}\n`
  s += '#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n'
  segDurations.forEach((d, i) => {
    s += `#EXTINF:${d.toFixed(6)},\nseg_${String(i).padStart(5, '0')}.ts\n`
  })
  s += '#EXT-X-ENDLIST\n'
  return s
}

/* ------------------------------ public API ----------------------------- */

/**
 * Ensures the VOD playlists (master + per-rung) exist for a room. Cheap and
 * idempotent: probes the source once, writes complete playlists with correct
 * durations + ENDLIST, and caches meta. Does NOT encode any media — segments
 * are produced lazily by ensureSegment when the player requests them.
 *
 * @throws if the source is missing or its duration can't be probed.
 */
export async function ensureHls(slug: string, inputPath: string): Promise<void> {
  const dir = hlsDir(slug)
  const master = join(dir, 'master.m3u8')

  // master.m3u8 is written last, so its presence means the playlists are ready.
  if (existsSync(master)) return

  const inflight = building.get(slug)
  if (inflight) return inflight

  const task = (async () => {
    if (!existsSync(inputPath)) throw new Error(`source not found: ${inputPath}`)

    const rungs = ladder()
    const src = await probeSource(inputPath)
    if (!(src.duration > 0)) throw new Error(`non-positive duration for ${inputPath}`)

    const segCount = Math.max(1, Math.ceil(src.duration / SEG_SECONDS))
    const segDurations = Array.from({ length: segCount }, (_, i) =>
      Math.min(SEG_SECONDS, src.duration - i * SEG_SECONDS)
    )

    await mkdir(dir, { recursive: true })
    await Promise.all(rungs.map((_, i) => mkdir(join(dir, `v${i}`), { recursive: true })))
    await Promise.all(
      rungs.map((_, i) => writeFile(join(dir, `v${i}`, 'playlist.m3u8'), buildVariant(segDurations)))
    )

    const meta: HlsMeta = { duration: src.duration, segCount, rungs, width: src.width, height: src.height }
    await writeFile(join(dir, 'meta.json'), JSON.stringify(meta))
    metaCache.set(slug, meta)

    // Write master LAST — its existence is the "playlists ready" signal above.
    await writeFile(master, buildMaster(rungs, src))
  })()

  building.set(slug, task)
  try {
    await task
  } finally {
    building.delete(slug)
  }
}

/** Loads a room's HLS meta (from cache, else meta.json on disk). */
async function loadMeta(slug: string): Promise<HlsMeta> {
  const cached = metaCache.get(slug)
  if (cached) return cached
  const raw = await readFile(join(hlsDir(slug), 'meta.json'), 'utf8')
  const meta = JSON.parse(raw) as HlsMeta
  metaCache.set(slug, meta)
  return meta
}

/**
 * Ensures a single segment file exists, transcoding just its time window on
 * demand (and caching it on disk). Concurrent requests for the same segment
 * share one encode. This is what makes seeking cheap: jumping to minute 60 only
 * encodes the ~4s window that covers it.
 *
 * @throws if indices are out of range or the encode fails / is queued out.
 */
export async function ensureSegment(
  slug: string,
  inputPath: string,
  vIndex: number,
  segIndex: number
): Promise<void> {
  const dir = hlsDir(slug)
  const segName = `seg_${String(segIndex).padStart(5, '0')}.ts`
  const segPath = join(dir, `v${vIndex}`, segName)
  if (existsSync(segPath)) return

  const key = `${slug}/v${vIndex}/${segIndex}`
  const inflight = segJobs.get(key)
  if (inflight) return inflight

  const task = (async () => {
    const meta = await loadMeta(slug)
    const rung = meta.rungs[vIndex]
    if (!rung) throw new Error(`bad variant index ${vIndex}`)
    if (segIndex < 0 || segIndex >= meta.segCount) throw new Error(`bad segment index ${segIndex}`)
    if (!existsSync(inputPath)) throw new Error(`source not found: ${inputPath}`)

    const start = segIndex * SEG_SECONDS
    const dur = Math.min(SEG_SECONDS, meta.duration - start)

    // Write to a .part file, then atomically rename — a reader never sees a
    // half-written segment.
    const partPath = `${segPath}.part`

    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      // Accurate input seek: fast (jumps to the nearest keyframe then decodes to
      // the exact start), so late segments cost the same as early ones.
      '-ss', String(start), '-i', inputPath, '-t', String(dur),
      '-vf', `scale=-2:${rung.height}`,
      '-threads', String(THREADS),
      '-c:v', 'libx264', '-preset', PRESET, '-crf', '23', '-pix_fmt', 'yuv420p',
      // One keyframe at the segment start, none forced mid-segment (each 4s
      // segment is self-contained and begins on an IDR by construction).
      '-g', '9999', '-keyint_min', '9999', '-sc_threshold', '0',
      '-maxrate', rung.maxrate, '-bufsize', rung.bufsize,
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      // Shift PTS to the segment's real timeline position so playback across
      // independently-encoded segments stays continuous and seekable.
      '-muxdelay', '0', '-muxpreload', '0', '-output_ts_offset', String(start),
      '-f', 'mpegts', partPath,
    ]

    await runFfmpeg(slug, args)
    await rename(partPath, segPath)
  })()

  segJobs.set(key, task)
  try {
    await task
  } finally {
    segJobs.delete(key)
  }
}

/**
 * Tears down a room's HLS: kills any in-flight encodes and deletes cached
 * playlists/segments. Called when a room is deleted.
 */
export async function removeHls(slug: string): Promise<void> {
  const procs = procsBySlug.get(slug)
  if (procs) {
    for (const proc of procs) {
      try {
        proc.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }
    procsBySlug.delete(slug)
  }
  metaCache.delete(slug)
  building.delete(slug)
  try {
    await rm(hlsDir(slug), { recursive: true, force: true })
  } catch {
    /* nothing cached */
  }
}
