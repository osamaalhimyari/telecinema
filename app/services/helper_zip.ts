/*
|--------------------------------------------------------------------------
| Helper downloads — the helper servers as a zip, made from this code
|--------------------------------------------------------------------------
|
| The storage helper and the media helper live in `helpers/` of this project.
| Admin → Storage servers / Media servers offer each one as a zip, built here
| on request from an allow-list of files, so a key file (`.env`), logs or
| stored videos can never end up in a download.
|
| The zip is written by hand (deflate from node:zlib), so no package is needed.
|
*/

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import app from '@adonisjs/core/services/app'

export type HelperKind = 'storage' | 'media'

/** Files of a helper that may be downloaded; `node_modules` (media) is added whole. */
const SOURCE_FILES = ['server.mjs', 'package.json', 'package-lock.json', 'web.config', '.env.example', 'README.md']
const WITH_PACKAGES: Record<HelperKind, boolean> = { storage: false, media: true }

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A zip archive of `{ name, data }` entries (names use `/`). */
export function makeZip(entries: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  // A fixed date keeps the same sources giving the same zip: 2026-01-01 00:00.
  const dosTime = 0
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const packed = deflateRawSync(entry.data, { level: 9 })
    const useDeflate = packed.length < entry.data.length
    const body = useDeflate ? packed : entry.data
    const crc = crc32(entry.data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // names are UTF-8
    local.writeUInt16LE(useDeflate ? 8 : 0, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    parts.push(local, name, body)

    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(20, 4)
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(0x0800, 8)
    dir.writeUInt16LE(useDeflate ? 8 : 0, 10)
    dir.writeUInt16LE(dosTime, 12)
    dir.writeUInt16LE(dosDate, 14)
    dir.writeUInt32LE(crc, 16)
    dir.writeUInt32LE(body.length, 20)
    dir.writeUInt32LE(entry.data.length, 24)
    dir.writeUInt16LE(name.length, 28)
    dir.writeUInt32LE(offset, 42)
    central.push(dir, name)

    offset += local.length + name.length + body.length
  }

  const centralSize = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...central, end])
}

async function walk(dir: string, prefix: string, out: { name: string; data: Buffer }[]) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await walk(path, `${prefix}${entry.name}/`, out)
    else if (entry.isFile()) out.push({ name: `${prefix}${entry.name}`, data: await readFile(path) })
  }
}

/** The version written in the helper's own `server.mjs`. */
export async function helperVersion(kind: HelperKind): Promise<string> {
  try {
    const source = await readFile(app.makePath('helpers', kind, 'server.mjs'), 'utf8')
    return /const VERSION = '([^']+)'/.exec(source)?.[1] ?? '0'
  } catch {
    return '0'
  }
}

/** The helper of [kind] as a zip. Throws when its files are not on this server. */
export async function helperZip(kind: HelperKind): Promise<{ name: string; data: Buffer }> {
  const root = app.makePath('helpers', kind)
  const entries: { name: string; data: Buffer }[] = []
  for (const file of SOURCE_FILES) {
    try {
      entries.push({ name: file, data: await readFile(join(root, file)) })
    } catch {}
  }
  if (!entries.some((e) => e.name === 'server.mjs')) throw new Error('helper_files_missing')
  if (WITH_PACKAGES[kind]) {
    const modules = join(root, 'node_modules')
    const there = await stat(modules).then((s) => s.isDirectory(), () => false)
    if (there) await walk(modules, 'node_modules/', entries)
  }
  return { name: `telecinema-${kind}-helper-${await helperVersion(kind)}.zip`, data: makeZip(entries) }
}
