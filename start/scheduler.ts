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
*/
import logger from '@adonisjs/core/services/logger'
import { sendDueReminders } from '#services/push'

const EVERY_MS = 60_000

const timer = setInterval(() => {
  sendDueReminders().catch((error) => logger.warn({ err: error }, '[scheduler] reminders failed'))
}, EVERY_MS)
timer.unref()
