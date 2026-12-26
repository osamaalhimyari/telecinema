/**
 * Admin → Usage: what the server measures about itself, a row a day.
 *
 *  - Rooms and viewers come from the live room list of this process, read
 *    every minute; the day keeps the highest reading.
 *  - Storage is the size of `storage/` here plus what each storage server
 *    reports, read every half hour; the day keeps the last reading.
 *  - Traffic per day is not stored here: the storage and media servers
 *    already keep it, and the page reads it from them.
 *
 * Only measured numbers: a day the server did not run has no row.
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import app from '@adonisjs/core/services/app'
import { DateTime } from 'luxon'
import StorageHelper from '#models/storage_helper'
import UsageDay from '#models/usage_day'
import { liveTotals } from '#start/socket'

const STORAGE_EVERY_MS = 30 * 60_000
let storageAt = 0
let storageBytes: number | null = null

async function folderBytes(dir: string): Promise<number> {
  let total = 0
  let names: string[] = []
  try {
    names = await readdir(dir)
  } catch {
    return 0
  }
  for (const name of names) {
    try {
      const path = join(dir, name)
      const info = await stat(path)
      total += info.isDirectory() ? await folderBytes(path) : info.size
    } catch {}
  }
  return total
}

/** Storage in use now: this server's `storage/` and the storage servers' own count. */
export async function storageInUse(): Promise<number> {
  const local = await folderBytes(app.makePath('storage'))
  const helpers = await StorageHelper.query().where('enabled', true)
  return local + helpers.reduce((sum, h) => sum + (Number(h.usedBytes) || 0), 0)
}

export function today(now = DateTime.utc()): string {
  return now.toFormat('yyyy-LL-dd')
}

/** One reading. `live` and `storage` are given by tests; the server reads its own. */
export async function sampleUsage(
  opts: { live?: { rooms: number; viewers: number }; storage?: number | null; day?: string } = {}
): Promise<UsageDay> {
  const live = opts.live ?? liveTotals()
  if (opts.storage !== undefined) {
    storageBytes = opts.storage
  } else if (Date.now() - storageAt > STORAGE_EVERY_MS) {
    storageAt = Date.now()
    storageBytes = await storageInUse().catch(() => storageBytes)
  }
  const day = opts.day ?? today()
  const row = (await UsageDay.findBy('day', day)) ?? new UsageDay().fill({ day, peakRooms: 0, peakViewers: 0 })
  row.peakRooms = Math.max(row.peakRooms, live.rooms)
  row.peakViewers = Math.max(row.peakViewers, live.viewers)
  if (storageBytes !== null) row.storageBytes = storageBytes
  await row.save()
  return row
}
