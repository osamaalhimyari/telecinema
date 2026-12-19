/*
|--------------------------------------------------------------------------
| Background timers of the web server
|--------------------------------------------------------------------------
|
| Preloaded only in the `web` environment, so `node ace` commands (migrations,
| tests) never start them.
|
| Every minute: reminders for rooms whose scheduled watch time is close
| (`#services/push` → sendDueReminders). Each room is claimed in the database
| before sending, so a restart or a second server process never sends twice.
|
| Every 2 hours (first run a minute after start): release alerts for favorited
| titles (`#services/release_alerts` → checkReleases), claimed once a day.
|
| Every minute: the database backup, when it is switched on and its period
| has passed (`#services/db_backup` → runDueBackup).
*/
import logger from '@adonisjs/core/services/logger'
import { sendDueReminders } from '#services/push'
import { checkReleases } from '#services/release_alerts'
import { runDueBackup } from '#services/db_backup'

const EVERY_MS = 60_000

const timer = setInterval(() => {
  sendDueReminders().catch((error) => logger.warn({ err: error }, '[scheduler] reminders failed'))
}, EVERY_MS)
timer.unref()

const RELEASES_EVERY_MS = 2 * 60 * 60_000
const runReleases = () =>
  checkReleases().catch((error) => logger.warn({ err: error }, '[scheduler] release alerts failed'))
setTimeout(runReleases, 60_000).unref()
setInterval(runReleases, RELEASES_EVERY_MS).unref()

setInterval(() => {
  runDueBackup().catch((error) => logger.warn({ err: error }, '[scheduler] database backup failed'))
}, EVERY_MS).unref()
