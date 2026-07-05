/*
|--------------------------------------------------------------------------
| HLS transcoder — adaptive multi-quality streaming for file rooms
|--------------------------------------------------------------------------
|
| Turns a room's on-disk video (upload/download rooms, under storage/videos/)
| into a multi-bitrate HLS ladder that media_kit / libmpv plays and adapts
| across automatically. Output lives under storage/hls/<slug>/:
|
|     master.m3u8            ← the app opens this ("Auto" — client-side ABR)
|     v0/playlist.m3u8 + v0/seg_*.ts   (720p)
|     v1/playlist.m3u8 + v1/seg_*.ts   (480p)
|     v2/playlist.m3u8 + v2/seg_*.ts   (240p)
|
| This is ADDITIVE: the existing /video/:filename progressive route is
| untouched, so older app builds that don't know about /hls keep working.
|
| Transcoding runs on demand (first play), streams segments as they are written
| (event playlist) and is cached on disk, so later viewers of the same room
| reuse it. Preset/ladder are tuned so the transcode stays ahead of real-time
| playback on modest hardware; override via env for a beefier server.
|
*/

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, sep } from 'node:path'
import { createRequire } from 'node:module'
import app from '@adonisjs/core/services/app'

const nodeRequire = createRequire(import.meta.url)

/**
 * The bitrate ladder, highest → lowest. Kept to three rungs by default because
 * every extra rung is another parallel x264 encode; on a modest box three
 * `ultrafast` encodes stay ahead of real-time playback, four do not. Add a rung
 * (e.g. 360p) via HLS_RENDITIONS=4 when the server has the headroom.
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
  // Default 3-rung ladder (720p / 480p / 240p).
  return [LADDER_4[0], LADDER_4[1], LADDER_4[3]]
}

/** x264 speed/quality preset. `ultrafast` keeps on-demand transcode ahead of
 *  playback on limited CPU; use e.g. HLS_PRESET=veryfast on stronger hardware. */
const PRESET = process.env.HLS_PRESET || 'ultrafast'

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

/* ------------------------------- job map ------------------------------- */

interface HlsJob {
  proc: ChildProcess
  ready: Promise<void>
  failed: boolean
}

const jobs = new Map<string, HlsJob>()

/** Absolute path to a room's HLS output directory. */
export function hlsDir(slug: string): string {
  return app.makePath('storage/hls', slug)
}

/** Polls for a file to appear, up to `timeoutMs`. Resolves true once it exists. */
async function waitForFile(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) return true
    await new Promise((r) => setTimeout(r, 150))
  }
  return existsSync(path)
}

/**
 * Ensures an HLS rendition set exists (and is at least playable) for a room.
 *
 * - If a full transcode is already cached on disk, returns immediately.
 * - If a transcode is already running for this slug, waits on it.
 * - Otherwise starts ffmpeg and resolves once master.m3u8 has been written
 *   (segments keep being produced in the background).
 *
 * @throws if the transcode can't be started or master.m3u8 never appears.
 */
export async function ensureHls(slug: string, inputPath: string): Promise<void> {
  const dir = hlsDir(slug)
  const master = join(dir, 'master.m3u8')

  // Cached from a previous (completed) run.
  if (existsSync(master) && !jobs.has(slug)) return

  const running = jobs.get(slug)
  if (running && !running.failed) return running.ready

  if (!existsSync(inputPath)) throw new Error(`source not found: ${inputPath}`)

  const bin = resolveFfmpegBin()
  const rungs = ladder()

  // Pre-create the per-variant segment directories (ffmpeg won't mkdir them).
  await mkdir(dir, { recursive: true })
  await Promise.all(rungs.map((_, i) => mkdir(join(dir, `v${i}`), { recursive: true })))

  // Build the filter graph + maps + per-rung bitrate caps dynamically so the
  // ladder length is the single source of truth.
  const n = rungs.length
  const splitLabels = rungs.map((_, i) => `[v${i}]`).join('')
  const scaleChain = rungs.map((r, i) => `[v${i}]scale=-2:${r.height}[v${i}o]`).join(';')
  const filter = `[0:v]split=${n}${splitLabels};${scaleChain}`

  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath, '-filter_complex', filter]
  rungs.forEach((_, i) => args.push('-map', `[v${i}o]`))
  rungs.forEach(() => args.push('-map', '0:a:0?')) // one audio rendition per variant (optional if silent)

  args.push('-c:v', 'libx264', '-preset', PRESET, '-crf', '23', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0')
  rungs.forEach((r, i) => {
    args.push(`-b:v:${i}`, r.vbits, `-maxrate:v:${i}`, r.maxrate, `-bufsize:v:${i}`, r.bufsize)
  })
  args.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2')

  const varMap = rungs.map((_, i) => `v:${i},a:${i}`).join(' ')
  // ffmpeg copies the separator we give it into the master playlist's variant
  // URIs. On Windows path.join yields backslashes, which are invalid in an HLS
  // URI, so hand ffmpeg forward-slash output paths (it accepts them on Windows).
  const out = dir.split(sep).join('/')
  args.push(
    '-f', 'hls',
    '-hls_time', '4',
    '-hls_playlist_type', 'event',
    '-hls_flags', 'independent_segments',
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', varMap,
    '-hls_segment_filename', `${out}/v%v/seg_%03d.ts`,
    `${out}/v%v/playlist.m3u8`
  )

  const proc = spawn(bin, args, { windowsHide: true })
  let stderrTail = ''
  proc.stderr?.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-2000)
  })

  const job: HlsJob = { proc, failed: false, ready: Promise.resolve() }
  job.ready = (async () => {
    const ok = await waitForFile(master, 30000)
    if (!ok) {
      job.failed = true
      throw new Error(`hls transcode did not produce master.m3u8: ${stderrTail}`)
    }
  })()

  proc.on('exit', (code) => {
    // Non-zero exit before master appeared marks the job failed so a later
    // request can retry from scratch. A clean finish just leaves the cache.
    if (code && code !== 0 && !existsSync(master)) job.failed = true
    // Keep the entry only while running; drop it once ffmpeg is done so the
    // "cached on disk" fast-path takes over.
    if (jobs.get(slug) === job) jobs.delete(slug)
  })

  jobs.set(slug, job)
  return job.ready
}

/**
 * Tears down a room's HLS: kills any running transcode and deletes its cached
 * segments. Called when a room is deleted.
 */
export async function removeHls(slug: string): Promise<void> {
  const job = jobs.get(slug)
  if (job) {
    try {
      job.proc.kill('SIGKILL')
    } catch {
      /* already gone */
    }
    jobs.delete(slug)
  }
  try {
    await rm(hlsDir(slug), { recursive: true, force: true })
  } catch {
    /* nothing cached */
  }
}
