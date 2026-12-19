import type { HttpContext } from '@adonisjs/core/http'
import BackupRun from '#models/backup_run'
import { getSetting } from '#services/app_settings'
import { backupRunning, backupSupported, backupTarget, nextBackupAt, runBackup, testBackup } from '#services/db_backup'

/**
 * Admin → Database backup: the runs of the backup, and buttons to test the
 * connection and run it now. The connection and the period are set in
 * Settings → Database backup.
 */
export default class BackupController {
  async index({ view }: HttpContext) {
    const runs = await BackupRun.query().orderBy('id', 'desc').limit(30)
    const target = await backupTarget()
    const next = await nextBackupAt()
    return view.render('admin/backup/index', {
      supported: backupSupported(),
      enabled: await getSetting<boolean>('backup', 'enabled'),
      everyHours: await getSetting<number>('backup', 'every_hours'),
      target: target.host && target.database ? `${target.database} on ${target.host}:${target.port}` : null,
      running: backupRunning(),
      next: next ? next.toFormat('yyyy-LL-dd HH:mm') : null,
      runs: runs.map((r) => ({
        started: r.startedAt ? r.startedAt.toFormat('yyyy-LL-dd HH:mm') : '—',
        trigger: r.trigger === 'manual' ? 'By hand' : 'Scheduled',
        ok: r.ok,
        running: !r.finishedAt,
        tables: r.tablesCount ?? 0,
        rows: r.rowsCount ?? 0,
        seconds: r.seconds ?? 0,
        error: r.error,
      })),
    })
  }

  async test({ response, session }: HttpContext) {
    const result = await testBackup()
    session.flash(result.ok ? 'success' : 'error', result.text)
    return response.redirect('/admin/backup')
  }

  async run({ response, session }: HttpContext) {
    const run = await runBackup('manual')
    if (!run) session.flash('error', 'A backup is already running.')
    else if (run.ok) session.flash('success', `Backup done: ${run.tablesCount} table(s), ${run.rowsCount} row(s) in ${run.seconds} s.`)
    else session.flash('error', `The backup failed: ${run.error}`)
    return response.redirect('/admin/backup')
  }
}
