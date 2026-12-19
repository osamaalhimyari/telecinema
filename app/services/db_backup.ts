/*
|--------------------------------------------------------------------------
| Database backup — copy every table into a second MySQL database
|--------------------------------------------------------------------------
|
| Settings → Database backup names a second MySQL database and a period.
| `start/scheduler.ts` calls `runDueBackup` every minute; a run copies every
| table (structure and rows) of this site's database into the backup one,
| replacing the tables that are there. Each run is a row in `backup_runs`
| (Admin → Database backup).
|
| Works when this site itself runs on MySQL (the live site). The source is
| read on its own connection with dates and JSON kept as text, so values
| arrive in the backup exactly as stored.
|
*/

import { DateTime } from 'luxon'
import mysql from 'mysql2/promise'
import type { Connection } from 'mysql2/promise'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import BackupRun from '#models/backup_run'
import { getSetting } from '#services/app_settings'

const ROWS_PER_BATCH = 500
const CONNECT_TIMEOUT_MS = 15_000
/** Finished runs kept in the list. */
const KEEP_RUNS = 50

export interface BackupTarget {
  host: string
  port: number
  user: string
  password: string
  database: string
}

export class BackupError extends Error {}

/** Whether this site's own database is MySQL (the backup copies MySQL to MySQL). */
export function backupSupported(): boolean {
  return env.get('DB_CONNECTION', 'sqlite') === 'mysql'
}

function source(): BackupTarget {
  return {
    host: env.get('DB_HOST', '127.0.0.1'),
    port: Number(env.get('DB_PORT', 3306)),
    user: env.get('DB_USER', 'root'),
    password: env.get('DB_PASSWORD', ''),
    database: env.get('DB_DATABASE') ?? '',
  }
}

export async function backupTarget(): Promise<BackupTarget> {
  // An empty setting may come back as null; never turn that into the text "null".
  const text = async (key: string) => String((await getSetting<string | null>('backup', key)) ?? '')
  return {
    host: (await text('host')).trim(),
    port: Number(await getSetting<number>('backup', 'port')) || 3306,
    user: (await text('user')).trim(),
    password: await text('password'),
    database: (await text('database')).trim(),
  }
}

/** Why [target] cannot be used, or null when it can. */
function targetProblem(target: BackupTarget): string | null {
  if (!backupSupported()) return 'The backup works when this site runs on MySQL.'
  if (!target.host || !target.user || !target.database) return 'Fill in the backup database host, user and name in Settings.'
  const src = source()
  const sameHost = target.host.toLowerCase() === src.host.toLowerCase() && target.port === src.port
  if (sameHost && target.database.toLowerCase() === src.database.toLowerCase()) {
    return 'The backup database is this site\'s own database. Choose another one.'
  }
  return null
}

function open(to: BackupTarget): Promise<Connection> {
  return mysql.createConnection({
    host: to.host,
    port: to.port,
    user: to.user,
    password: to.password,
    database: to.database,
    connectTimeout: CONNECT_TIMEOUT_MS,
    charset: 'utf8mb4',
    // Values travel as stored: dates as text, big numbers as text, JSON as text.
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    typeCast: (field, next) => (field.type === 'JSON' ? field.string('utf8') : next()),
  })
}

const q = (name: string) => '`' + name.replace(/`/g, '``') + '`'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.slice(0, 480)
}

/** Tries to connect to the backup database. Returns a text for the admin. */
export async function testBackup(): Promise<{ ok: boolean; text: string }> {
  const target = await backupTarget()
  const problem = targetProblem(target)
  if (problem) return { ok: false, text: problem }
  let conn: Connection | null = null
  try {
    conn = await open(target)
    const [rows] = await conn.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")
    return { ok: true, text: `Connected. The backup database has ${(rows as unknown[]).length} table(s) now.` }
  } catch (error) {
    return { ok: false, text: `Could not connect: ${message(error)}` }
  } finally {
    await conn?.end().catch(() => {})
  }
}

async function copyAll(src: Connection, dst: Connection): Promise<{ tables: number; rows: number }> {
  const [list] = await src.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")
  const tables = (list as Record<string, string>[]).map((row) => String(Object.values(row)[0]))

  await dst.query('SET FOREIGN_KEY_CHECKS = 0')
  await dst.query("SET SESSION sql_mode = 'NO_AUTO_VALUE_ON_ZERO'")
  let rows = 0
  try {
    for (const table of tables) {
      const [created] = await src.query(`SHOW CREATE TABLE ${q(table)}`)
      const ddl = (created as Record<string, string>[])[0]?.['Create Table']
      if (!ddl) throw new BackupError(`Could not read the structure of ${table}.`)
      await dst.query(`DROP TABLE IF EXISTS ${q(table)}`)
      await dst.query(ddl)

      // Page by the primary key when there is one, so rows are not skipped or repeated.
      const [keys] = await src.query(`SHOW KEYS FROM ${q(table)} WHERE Key_name = 'PRIMARY'`)
      const order = (keys as { Column_name: string; Seq_in_index: number }[])
        .sort((a, b) => a.Seq_in_index - b.Seq_in_index)
        .map((key) => q(key.Column_name))
      const orderBy = order.length ? ` ORDER BY ${order.join(', ')}` : ''
      for (let offset = 0; ; offset += ROWS_PER_BATCH) {
        const [batch] = await src.query({
          sql: `SELECT * FROM ${q(table)}${orderBy} LIMIT ${ROWS_PER_BATCH} OFFSET ${offset}`,
          rowsAsArray: true,
        })
        const data = batch as unknown[][]
        if (data.length === 0) break
        await dst.query(`INSERT INTO ${q(table)} VALUES ?`, [data])
        rows += data.length
        if (data.length < ROWS_PER_BATCH) break
      }
    }
  } finally {
    await dst.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {})
  }
  return { tables: tables.length, rows }
}

let running = false

export function backupRunning(): boolean {
  return running
}

/** Runs one backup now and records it. Never throws. */
export async function runBackup(trigger: 'schedule' | 'manual'): Promise<BackupRun | null> {
  if (running) return null
  running = true
  const started = DateTime.now()
  const run = await BackupRun.create({ trigger, ok: false, startedAt: started })
  let src: Connection | null = null
  let dst: Connection | null = null
  try {
    const target = await backupTarget()
    const problem = targetProblem(target)
    if (problem) throw new BackupError(problem)
    src = await open(source())
    dst = await open(target)
    const done = await copyAll(src, dst)
    run.merge({ ok: true, tablesCount: done.tables, rowsCount: done.rows, error: null })
  } catch (error) {
    run.merge({ ok: false, error: message(error) })
    logger.warn({ err: error }, '[backup] the database backup failed')
  } finally {
    await src?.end().catch(() => {})
    await dst?.end().catch(() => {})
    running = false
  }
  const finished = DateTime.now()
  run.merge({ finishedAt: finished, seconds: Math.round(finished.diff(started).as('seconds')) })
  await run.save().catch(() => {})
  // Keep the list short.
  const old = await BackupRun.query().orderBy('id', 'desc').offset(KEEP_RUNS).limit(1000)
  if (old.length) await BackupRun.query().whereIn('id', old.map((r) => r.id)).delete()
  return run
}

/** Called every minute: runs the backup when it is switched on and its period has passed. */
export async function runDueBackup(): Promise<void> {
  if (running || !backupSupported()) return
  if (!(await getSetting<boolean>('backup', 'enabled'))) return
  const hours = Number(await getSetting<number>('backup', 'every_hours')) || 24
  const last = await BackupRun.query().orderBy('id', 'desc').first()
  if (last?.startedAt && DateTime.now().diff(last.startedAt).as('hours') < hours) return
  await runBackup('schedule')
}

/** When the next scheduled run is due, or null when the backup is off. */
export async function nextBackupAt(): Promise<DateTime | null> {
  if (!backupSupported() || !(await getSetting<boolean>('backup', 'enabled'))) return null
  const hours = Number(await getSetting<number>('backup', 'every_hours')) || 24
  const last = await BackupRun.query().orderBy('id', 'desc').first()
  return last?.startedAt ? last.startedAt.plus({ hours }) : DateTime.now()
}
