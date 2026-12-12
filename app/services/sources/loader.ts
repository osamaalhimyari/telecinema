import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import app from '@adonisjs/core/services/app'
import { SourceError } from '#services/sources/errors'

/*
|--------------------------------------------------------------------------
| Finding, loading and storing source scripts
|--------------------------------------------------------------------------
|
| version 0  → resources/sources/<key>/index.js   (shipped in the repo)
| version N  → storage/sources/<key>/vN/index.js  (admin upload N)
|
| `storage/` survives a deploy, so uploads are not lost. A new upload gets a
| new folder, and the file is imported by its own path (plus its mtime), so
| the new code is used at once without a restart — Node caches a module per
| url, and every version has a different url.
*/

export interface SourceMeta {
  key: string
  name: { en: string; ar?: string }
  icon?: string
  supports?: ('movie' | 'series')[]
  hosts?: string[]
  /** Mirror urls used when the admin has added none. */
  sites?: string[]
  /** `direct` (mp4/hls links, the default) or `magnet` (torrents). */
  kind?: 'direct' | 'magnet'
  /** Ask the user to confirm/edit the search name first (default true for direct sources). */
  askName?: boolean
  /** The name prompt also accepts a pasted page link. */
  acceptsLink?: boolean
  /** Run `find` when the title page opens, to show whether anything exists. */
  preload?: boolean
}

export interface SourceModule {
  meta: SourceMeta
  find: (ctx: unknown, query: unknown) => Promise<unknown>
  episodes?: (ctx: unknown, query: unknown) => Promise<unknown>
  resolve?: (ctx: unknown, ref: unknown) => Promise<unknown>
}

const KEY_RE = /^[a-z0-9][a-z0-9-]{1,39}$/
const MAX_FILE_BYTES = 1024 * 1024
const KEEP_VERSIONS = 3

export function isSourceKey(v: string): boolean {
  return KEY_RE.test(v)
}

export function scriptDir(key: string, version: number): string {
  return version > 0
    ? app.makePath('storage/sources', key, `v${version}`)
    : app.makePath('resources/sources', key)
}

/** Checks the module's shape; returns it typed or throws with the reason. */
export function validateModule(mod: any): SourceModule {
  const meta = mod?.meta
  if (!meta || typeof meta !== 'object') throw new SourceError('script_no_meta', 422)
  if (typeof meta.key !== 'string' || !KEY_RE.test(meta.key)) throw new SourceError('script_bad_key', 422)
  if (!meta.name || typeof meta.name.en !== 'string' || !meta.name.en.trim()) {
    throw new SourceError('script_no_name', 422)
  }
  if (typeof mod.find !== 'function') throw new SourceError('script_no_find', 422)
  if (mod.episodes !== undefined && typeof mod.episodes !== 'function') throw new SourceError('script_bad_episodes', 422)
  if (mod.resolve !== undefined && typeof mod.resolve !== 'function') throw new SourceError('script_bad_resolve', 422)
  if (meta.hosts !== undefined && !Array.isArray(meta.hosts)) throw new SourceError('script_bad_hosts', 422)
  return mod as SourceModule
}

const modules = new Map<string, Promise<SourceModule>>()

/** Imports and validates a script file. Cached per file url + mtime. */
export async function importScript(file: string): Promise<SourceModule> {
  let st
  try {
    st = await stat(file)
  } catch {
    throw new SourceError('source_script_missing', 500)
  }
  const href = `${pathToFileURL(file).href}?m=${Math.floor(st.mtimeMs)}`
  let p = modules.get(href)
  if (!p) {
    p = import(href).then(validateModule)
    modules.set(href, p)
    p.catch(() => modules.delete(href))
  }
  return p
}

export function loadScript(key: string, version: number): Promise<SourceModule> {
  return importScript(join(scriptDir(key, version), 'index.js'))
}

/** Upload numbers that still have a folder on disk, newest first. */
export async function storedVersions(key: string): Promise<number[]> {
  try {
    const names = await readdir(app.makePath('storage/sources', key))
    return names
      .map((n) => /^v(\d+)$/.exec(n)?.[1])
      .filter((n): n is string => !!n)
      .map(Number)
      .sort((a, b) => b - a)
  } catch {
    return []
  }
}

export async function hasBundled(key: string): Promise<boolean> {
  try {
    await stat(join(scriptDir(key, 0), 'index.js'))
    return true
  } catch {
    return false
  }
}

export interface IncomingFile {
  /** The name the admin's file had. */
  clientName: string
  /** Where the upload sits now. */
  tmpPath: string
  size: number
}

/**
 * Stores an upload as the next version of whatever source its `meta.key`
 * names. One file is the script; several files must include `index.js` (the
 * entry) and may import each other with `./name.js`. Returns the meta and the
 * new version number. Nothing is changed when the script fails to load.
 */
export async function storeUpload(
  files: IncomingFile[],
  currentVersion: (key: string) => Promise<number>
): Promise<{ meta: SourceMeta; version: number }> {
  if (!files.length) throw new SourceError('script_no_file', 422)
  for (const f of files) {
    if (!/\.m?js$/i.test(f.clientName)) throw new SourceError('script_not_js', 422)
    if (f.size > MAX_FILE_BYTES) throw new SourceError('script_too_large', 422)
  }
  const entry = files.length === 1 ? files[0] : files.find((f) => basename(f.clientName).toLowerCase() === 'index.js')
  if (!entry) throw new SourceError('script_no_index', 422)

  const staging = app.makePath('storage/sources/.incoming', randomUUID())
  await mkdir(staging, { recursive: true })
  try {
    for (const f of files) {
      const name = f === entry ? 'index.js' : basename(f.clientName).replace(/[^\w.-]/g, '_')
      await copyFile(f.tmpPath, join(staging, name))
    }
    let mod: SourceModule
    try {
      mod = await importScript(join(staging, 'index.js'))
    } catch (e) {
      if (e instanceof SourceError) throw e
      throw new SourceError(`script_load_failed: ${(e as Error)?.message ?? e}`.slice(0, 300), 422)
    }
    const key = mod.meta.key
    const used = Math.max(await currentVersion(key), ...(await storedVersions(key)), 0)
    const version = used + 1
    const target = scriptDir(key, version)
    await mkdir(app.makePath('storage/sources', key), { recursive: true })
    await rename(staging, target)
    return { meta: mod.meta, version }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** Keeps the newest uploads (and the one in use); removes older folders. */
export async function pruneVersions(key: string, inUse: number): Promise<void> {
  const versions = await storedVersions(key)
  for (const v of versions.slice(KEEP_VERSIONS)) {
    if (v === inUse) continue
    await rm(scriptDir(key, v), { recursive: true, force: true }).catch(() => {})
  }
}
