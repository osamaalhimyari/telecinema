/*
|--------------------------------------------------------------------------
| Admin settings warm-up
|--------------------------------------------------------------------------
|
| Loads the admin-panel settings before the HTTP server takes requests, so
| hot-path sync reads (sign-in enforcement, chat limits) see the saved values
| from the first request after a restart, not the .env fallback. Errors (e.g.
| table not migrated yet) are swallowed inside warmSettings: fallbacks apply.
*/
import { warmSettings } from '#services/app_settings'

await warmSettings()
