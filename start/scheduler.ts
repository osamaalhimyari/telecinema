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
|
| Every 10 minutes (first run 5 minutes after start): the source health check,
| when its period has passed (`#services/source_health` → runDueSourceCheck).
|
| Every minute: one reading for Admin → Usage (`#services/usage` → sampleUsage).
*/
import logger from '@adonisjs/core/services/logger'
import { sendDueReminders } from '#services/push'
import { checkReleases } from '#services/release_alerts'
import { runDueBackup } from '#services/db_backup'
import { runDueSourceCheck } from '#services/source_health'
import { sampleUsage } from '#services/usage'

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

const runSourceCheck = () =>
  runDueSourceCheck().catch((error) => logger.warn({ err: error }, '[scheduler] source health check failed'))
setTimeout(runSourceCheck, 5 * 60_000).unref()
setInterval(runSourceCheck, 10 * 60_000).unref()

setInterval(() => {
  sampleUsage().catch((error) => logger.warn({ err: error }, '[scheduler] usage reading failed'))
}, EVERY_MS).unref()
