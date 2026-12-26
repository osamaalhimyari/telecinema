/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { readFile } from 'node:fs/promises'
import { middleware } from '#start/kernel'
import router from '@adonisjs/core/services/router'
import app from '@adonisjs/core/services/app'

const RoomsController = () => import('#controllers/rooms_controller')
const VideosController = () => import('#controllers/videos_controller')
const RoomsApiController = () => import('#controllers/api/rooms_api_controller')
const PushApiController = () => import('#controllers/api/push_api_controller')
const RoomExtrasApiController = () => import('#controllers/api/room_extras_api_controller')
const RoomEpisodesApiController = () => import('#controllers/api/room_episodes_api_controller')
const FavoritesApiController = () => import('#controllers/api/favorites_api_controller')
const TopcinemaApiController = () => import('#controllers/api/topcinema_api_controller')
const SourcesApiController = () => import('#controllers/api/sources_api_controller')
const IwaatchApiController = () => import('#controllers/api/iwaatch_api_controller')
const AppVersionsApiController = () => import('#controllers/api/app_versions_api_controller')
const ShowcaseApiController = () => import('#controllers/api/showcase_api_controller')
const MobyApiController = () => import('#controllers/api/moby_api_controller')
const ReportsApiController = () => import('#controllers/api/reports_api_controller')
const AdminReportsController = () => import('#controllers/admin/reports_controller')
const AdminUsageController = () => import('#controllers/admin/usage_controller')
const EmojisApiController = () => import('#controllers/api/emojis_api_controller')
const MemesApiController = () => import('#controllers/api/memes_api_controller')
const AdminSessionController = () => import('#controllers/admin/admin_session_controller')
const AdminVersionsController = () => import('#controllers/admin/app_versions_controller')
const AdminEmojisController = () => import('#controllers/admin/emojis_controller')
const AdminMemesController = () => import('#controllers/admin/memes_controller')
const AdminThemesController = () => import('#controllers/admin/themes_controller')
const ThemeApiController = () => import('#controllers/api/theme_api_controller')
const AdminScraperSitesController = () => import('#controllers/admin/scraper_sites_controller')
const AdminSourcesController = () => import('#controllers/admin/sources_controller')
const AdminUsersController = () => import('#controllers/admin/users_controller')
const AdminGroupsController = () => import('#controllers/admin/groups_controller')
const AdminRoomsController = () => import('#controllers/admin/rooms_controller')
const AdminSettingsController = () => import('#controllers/admin/settings_controller')
const AdminNotificationsController = () => import('#controllers/admin/notifications_controller')
const AdminReleasesController = () => import('#controllers/admin/releases_controller')
const AdminStorageHelpersController = () => import('#controllers/admin/storage_helpers_controller')
const AdminMediaHelpersController = () => import('#controllers/admin/media_helpers_controller')
const AdminBackupController = () => import('#controllers/admin/backup_controller')
const AdminDevicesController = () => import('#controllers/admin/devices_controller')
const DeviceApiController = () => import('#controllers/api/device_api_controller')
const ReleasesApiController = () => import('#controllers/api/releases_api_controller')
const BrowseController = () => import('#controllers/browse_controller')
const WebAuthController = () => import('#controllers/web_auth_controller')
const AuthApiController = () => import('#controllers/api/auth_api_controller')
const GroupsApiController = () => import('#controllers/api/groups_api_controller')
const RoomShareApiController = () => import('#controllers/api/room_share_api_controller')

/*
|--------------------------------------------------------------------------
| Watch-party routes
|--------------------------------------------------------------------------
*/

/*
|--------------------------------------------------------------------------
| Mobile deep-link association files
|--------------------------------------------------------------------------
|
| Served so that a shared room link (https://<host>/room/:slug) opens the
| TeleCinema app instead of this website when the app is installed:
|   * Android App Links   → /.well-known/assetlinks.json
|   * iOS Universal Links → /.well-known/apple-app-site-association
|
| Both must be returned as application/json over HTTPS with no redirect. The
| static file middleware ignores dotfiles, so these explicit routes own the
| paths. The JSON lives under public/.well-known/ so the signing fingerprint
| (Android) and Apple Team ID can be edited without touching code.
*/
// The active event theme's effects for the website (public, cached by its address).
router.get('/theme-effects.js', [ThemeApiController, 'script']).as('web.themeEffects')

router.get('/.well-known/assetlinks.json', async ({ response }) => {
  const raw = await readFile(app.makePath('public/.well-known/assetlinks.json'), 'utf-8')
  // Parse + return the object so AdonisJS emits application/json itself.
  return response.json(JSON.parse(raw))
})
router.get('/.well-known/apple-app-site-association', async ({ response }) => {
  const raw = await readFile(app.makePath('public/.well-known/apple-app-site-association'), 'utf-8')
  return response.json(JSON.parse(raw))
})

/**
 * Home — signed out: the Google sign-in page; signed in: the rooms of my groups.
 */
router.get('/', [RoomsController, 'index']).as('home')

/**
 * Website sign-in with Google, sign-out, and group invite links.
 */
router.post('/auth/google', [WebAuthController, 'google']).as('web.auth.google')

/*
| Website pages that mirror the app's screens (shells; data comes from /api).
*/
const WebPagesController = () => import('#controllers/web_pages_controller')
router.get('/group/:id', [WebPagesController, 'group']).as('web.group').where('id', router.matchers.number())
router.get('/browse', [WebPagesController, 'browse']).as('web.browse')
router.get('/title/:type/:id', [WebPagesController, 'title']).as('web.title')
router.get('/cinema/title/:type/:id', [WebPagesController, 'cinemaTitle']).as('web.cinemaTitle')
router.get('/favorites', [WebPagesController, 'favorites']).as('web.favorites')
router.get('/settings', [WebPagesController, 'settings']).as('web.settings')
router.get('/downloads', [WebPagesController, 'downloads']).as('web.downloads')
router.get('/memes', [WebPagesController, 'memes']).as('web.memes')
// Pictures pasted into Admin → Send notification (the phone fetches them).
router.get('/push-image/:file', [AdminNotificationsController, 'image']).as('push.image')
router.post('/logout', [WebAuthController, 'logout']).as('web.logout')
router.get('/join/:code', [WebAuthController, 'join']).as('web.join')
// Copy-room share link: pick one of my groups and get my own copy of the room.
router.get('/r/:token', [WebAuthController, 'shareRoom']).as('web.shareRoom')

/*
| Everything below on the website needs a signed-in session (webAuth), and
| every room route checks that the user is a member of the room's group.
*/
router
  .group(() => {

/**
 * Create room — the form for uploading a video and (optionally) a password.
 */
router.get('/create', [RoomsController, 'create']).as('rooms.create')
router.post('/rooms', [RoomsController, 'store']).as('rooms.store')

/**
 * Progress poll for a room being created from a pasted video link.
 */
router
  .get('/rooms/download/:jobId', [RoomsController, 'downloadProgress'])
  .as('rooms.downloadProgress')

/**
 * Room — the synchronized video player for a single room.
 */
router.get('/room/:slug', [RoomsController, 'show']).as('rooms.show')

/**
 * Unlock a password-protected room, and delete a room with its video.
 */
router.post('/room/:slug/unlock', [RoomsController, 'unlock']).as('rooms.unlock')
router.post('/room/:slug/delete', [RoomsController, 'destroy']).as('rooms.destroy')


/**
 * Subtitle endpoints — upload an .srt/.vtt for an external room, and serve
 * stored subtitle files to the client overlay.
 */
router.post('/room/:slug/subtitle', [RoomsController, 'uploadSubtitle']).as('rooms.subtitle')
router.get('/room/:slug/subtitles/search', [RoomsController, 'searchSubtitles']).as('rooms.subtitles.search')
router
  .post('/room/:slug/subtitle/opensubtitles', [RoomsController, 'attachSubtitle'])
  .as('rooms.subtitle.attach')
router.post('/room/:slug/subtitle/personal', [RoomsController, 'personalSubtitle']).as('rooms.subtitle.personal')
router.put('/room/:slug', [RoomsController, 'update']).as('rooms.update')
  })
  // Then the device check: a blocked or waiting browser gets its page.
  .use([middleware.webAuth(), middleware.deviceGate({ site: true })])

router.get('/subtitles/:filename', [RoomsController, 'streamSubtitle']).as('subtitles.stream')

/**
 * Media streaming (range requests). Not behind webAuth: the app sends a Bearer
 * token, the website a session — VideosController checks group membership for
 * either.
 */
router.get('/video/:filename', [VideosController, 'stream']).as('videos.stream')
router.get('/stream/:slug', [VideosController, 'streamTorrent']).as('videos.streamTorrent')
router.get('/youtube/:slug', [VideosController, 'streamYoutube']).as('videos.streamYoutube')
router.get('/ext/:slug', [VideosController, 'streamExt']).as('videos.streamExt')
router.get('/hls/:slug/*', [VideosController, 'streamHls']).as('videos.hls')

/*
|--------------------------------------------------------------------------
| JSON API — consumed by the Flutter watch-party client
|--------------------------------------------------------------------------
|
| A thin, stateless mirror of the web room catalogue. The realtime watch
| experience (sync, chat, presence, reactions, voice) runs over the same
| Socket.io protocol as the web client; these routes only own the room
| catalogue and lifecycle over HTTP. All are exempt from CSRF in
| `config/shield.ts` (`/api/*`).
|
| Public: Google sign-in and the in-app updater (old builds must still be able
| to fetch the new, signed-in build). Everything else needs the Bearer token
| from sign-in (`apiAuth` middleware) and only shows the caller's groups.
*/
router
  .group(() => {
    router.post('/auth/google', [AuthApiController, 'google']).as('api.auth.google')

    // The moving posters on the sign-in screens (shown before signing in).
    router.get('/showcase', [ShowcaseApiController, 'index']).as('api.showcase')

    // In-app updates — the client asks if a newer build exists, then downloads
    // the APK (range-supported) from these two routes.
    router.get('/app/version', [AppVersionsApiController, 'check']).as('api.app.version')
    router.get('/app/download/:id', [AppVersionsApiController, 'download']).as('api.app.download')

    // The active event theme (Admin → Themes). Public: the sign-in page is themed too.
    router.get('/theme', [ThemeApiController, 'show']).as('api.theme.show')

    // Device approval: the state of the calling device, for the app's waiting
    // screen ("Check again"). Public, so a pending device can ask.
    router.get('/device', [DeviceApiController, 'show']).as('api.device')
  })
  .prefix('/api')

router
  .group(() => {
    router.get('/auth/me', [AuthApiController, 'me']).as('api.auth.me')
    router.get('/auth/watched', [AuthApiController, 'watched']).as('api.auth.watched')
    router.patch('/auth/preferences', [AuthApiController, 'preferences']).as('api.auth.preferences')
    router.post('/auth/logout', [AuthApiController, 'logout']).as('api.auth.logout')

    // Private groups. Literal segments before `:id`.
    router.get('/groups', [GroupsApiController, 'index']).as('api.groups.index')
    router.post('/groups', [GroupsApiController, 'store']).as('api.groups.store')
    router.post('/groups/join', [GroupsApiController, 'join']).as('api.groups.join')
    router.get('/groups/public', [GroupsApiController, 'publicIndex']).as('api.groups.public')
    router.get('/groups/:id', [GroupsApiController, 'show']).as('api.groups.show').where('id', router.matchers.number())
    router.patch('/groups/:id', [GroupsApiController, 'update']).as('api.groups.update').where('id', router.matchers.number())
    router.delete('/groups/:id', [GroupsApiController, 'destroy']).as('api.groups.destroy').where('id', router.matchers.number())
    router.post('/groups/:id/invite', [GroupsApiController, 'invite']).as('api.groups.invite').where('id', router.matchers.number())
    router.delete('/groups/:id/invite', [GroupsApiController, 'revokeInvite']).as('api.groups.revokeInvite').where('id', router.matchers.number())
    router.post('/groups/:id/join', [GroupsApiController, 'joinPublic']).as('api.groups.joinPublic').where('id', router.matchers.number())
    router
      .delete('/groups/:id/members/:userId', [GroupsApiController, 'removeMember'])
      .as('api.groups.removeMember')
      .where('id', router.matchers.number())
      .where('userId', router.matchers.number())

    router.get('/rooms', [RoomsApiController, 'index']).as('api.rooms.index')
    router.post('/rooms', [RoomsApiController, 'store']).as('api.rooms.store')
    router
      .get('/rooms/download/:jobId', [RoomsApiController, 'downloadProgress'])
      .as('api.rooms.downloadProgress')

    // Device-scoped server transfers — list this device's in-flight operations
    // and cancel one. Used by the app's operations panel.
    router.get('/operations', [RoomsApiController, 'operations']).as('api.operations.index')
    router
      .post('/rooms/download/:jobId/cancel', [RoomsApiController, 'cancelOperation'])
      .as('api.rooms.cancelDownload')
    // Copy-room share links. Literal `shared` segment before `:slug`.
    router.get('/rooms/shared/:token', [RoomShareApiController, 'preview']).as('api.rooms.shared')
    router.post('/rooms/shared/:token/copy', [RoomShareApiController, 'copy']).as('api.rooms.shared.copy')
    router.post('/rooms/:slug/share-link', [RoomShareApiController, 'create']).as('api.rooms.shareLink')
    router.get('/rooms/:slug', [RoomsApiController, 'show']).as('api.rooms.show')
    router.patch('/rooms/:slug', [RoomsApiController, 'update']).as('api.rooms.update')
    router.post('/rooms/:slug/unlock', [RoomsApiController, 'unlock']).as('api.rooms.unlock')
    router.post('/rooms/:slug/source', [RoomsApiController, 'setSource']).as('api.rooms.source')
    router.post('/rooms/:slug/stream/refresh', [RoomsApiController, 'refreshStream']).as('api.rooms.streamRefresh')
    router.delete('/rooms/:slug', [RoomsApiController, 'destroy']).as('api.rooms.destroy')
    router.delete('/rooms/:slug/video', [RoomEpisodesApiController, 'destroyVideo']).as('api.rooms.video.destroy')
    router
      .post('/rooms/:slug/subtitle', [RoomsApiController, 'uploadSubtitle'])
      .as('api.rooms.subtitle')
    // Recorded chat voice clip → stored under public/voice/ + broadcast to the room.
    router.post('/rooms/:slug/voice', [RoomsApiController, 'voice']).as('api.rooms.voice')
    // A question to Moby from this room: text, the frame on screen, a voice message.
    router.post('/rooms/:slug/moby', [MobyApiController, 'ask']).as('api.rooms.moby')
    // A user reports a message of this room, or the room itself.
    router.post('/rooms/:slug/report', [ReportsApiController, 'store']).as('api.rooms.report')

    // Push notifications: device registration, and inviting the group to a room.
    router.get('/push/config', [PushApiController, 'config']).as('api.push.config')
    router.post('/push/register', [PushApiController, 'register']).as('api.push.register')
    router.post('/push/unregister', [PushApiController, 'unregister']).as('api.push.unregister')
    router.post('/rooms/:slug/invite', [PushApiController, 'invite']).as('api.rooms.invite')
    router.patch('/rooms/:slug/settings', [RoomExtrasApiController, 'roomSettings']).as('api.rooms.settings')
    router.get('/rooms/:slug/permissions', [RoomExtrasApiController, 'permissionsShow']).as('api.rooms.permissions')
    router.put('/rooms/:slug/permissions', [RoomExtrasApiController, 'permissionsUpdate']).as('api.rooms.permissions.update')
    router.post('/rooms/:slug/transfer', [RoomExtrasApiController, 'transfer']).as('api.rooms.transfer')
    router.get('/rooms/:slug/rsvp', [RoomExtrasApiController, 'rsvpIndex']).as('api.rooms.rsvp')
    router.post('/rooms/:slug/rsvp', [RoomExtrasApiController, 'rsvpAnswer']).as('api.rooms.rsvp.answer')
    // Replay: chat / reactions stamped with the movie time.
    router.get('/rooms/:slug/events', [RoomExtrasApiController, 'events']).as('api.rooms.events')
    // Series rooms: episodes added one by one.
    router.get('/rooms/:slug/episodes', [RoomEpisodesApiController, 'index']).as('api.rooms.episodes')
    router.post('/rooms/:slug/episodes', [RoomEpisodesApiController, 'store']).as('api.rooms.episodes.store')
    router
      .patch('/rooms/:slug/episodes/:id', [RoomEpisodesApiController, 'update'])
      .as('api.rooms.episodes.update')
      .where('id', router.matchers.number())
    router
      .delete('/rooms/:slug/episodes/:id', [RoomEpisodesApiController, 'destroy'])
      .as('api.rooms.episodes.destroy')
      .where('id', router.matchers.number())
    router
      .post('/rooms/:slug/episodes/:id/play', [RoomEpisodesApiController, 'play'])
      .as('api.rooms.episodes.play')
      .where('id', router.matchers.number())
    router
      .patch('/groups/:id/mute', [RoomExtrasApiController, 'muteGroup'])
      .as('api.groups.mute')
      .where('id', router.matchers.number())
    router.get('/quick-messages', [RoomExtrasApiController, 'quickIndex']).as('api.quickMessages.index')
    router.put('/quick-messages', [RoomExtrasApiController, 'quickReplace']).as('api.quickMessages.replace')

    // Favorites — saved movies/series, one list per group.
    router.get('/favorites', [FavoritesApiController, 'index']).as('api.favorites.index')
    router.get('/releases', [ReleasesApiController, 'index']).as('api.releases.index')
    router.post('/releases/mute', [ReleasesApiController, 'mute']).as('api.releases.mute')
    router.post('/favorites', [FavoritesApiController, 'store']).as('api.favorites.store')
    router
      .delete('/favorites/:mediaId', [FavoritesApiController, 'destroy'])
      .as('api.favorites.destroy')

    // Link sources (scrapers). Each is a script managed from the admin; the
    // list drives the buttons on title pages (web + app).
    router.get('/sources', [SourcesApiController, 'index']).as('api.sources.index')
    router.post('/sources/:key/find', [SourcesApiController, 'find']).as('api.sources.find')
    router.post('/sources/:key/episodes', [SourcesApiController, 'episodes']).as('api.sources.episodes')
    router.post('/sources/:key/resolve', [SourcesApiController, 'resolve']).as('api.sources.resolve')

    // Old source routes, kept for app versions that call them directly. They
    // run the same source scripts as /api/sources.
    // Isolated "second way" — topcinema direct-download source resolution.
    // `hosts` is the admin-managed mirror list the picker offers, so a rotated
    // domain reaches the client without an app update. There is no discovery
    // route: the app walks the site itself (our IP is blocked there) and only
    // hands back the page url for us to resolve, because the file host binds
    // each link to the IP that asked for it.
    router.get('/topcinema/hosts', [TopcinemaApiController, 'hosts']).as('api.topcinema.hosts')
    router.get('/topcinema/resolve', [TopcinemaApiController, 'resolve']).as('api.topcinema.resolve')

    // Isolated "third way" — iwaatch direct-link source resolution (server-side,
    // because iwaatch is reachable from the server but geo-blocked for clients).
    router.get('/iwaatch/resolve', [IwaatchApiController, 'resolve']).as('api.iwaatch.resolve')

    // Reaction catalogue — the emoji palette + vibration patterns, fetched on
    // launch and cached on device. Pass `?revision=` to skip an unchanged body.
    router.get('/emojis', [EmojisApiController, 'index']).as('api.emojis.index')

    // Shared soundboard — the meme library, its uploads, and the clip audio.
    // Global, not room-scoped: a clip outlives the room it was added in.
    // There is no client delete route on purpose; removal is admin-only.
    router.get('/memes', [MemesApiController, 'index']).as('api.memes.index')
    router.post('/memes', [MemesApiController, 'store']).as('api.memes.store')
    router.get('/memes/:id/download', [MemesApiController, 'download']).as('api.memes.download')
  })
  .prefix('/api')
  // The website's pages use these too, signed in with their session cookie.
  // Then the device check: a blocked or waiting device gets 403.
  .use([middleware.apiAuth({ allowSession: true }), middleware.deviceGate()])

/*
|--------------------------------------------------------------------------
| Admin dashboard — in-app version management
|--------------------------------------------------------------------------
|
| A self-contained panel (own `admin` auth guard, own login) for publishing the
| Android builds the Flutter client updates to. Login is public; everything else
| sits behind the `adminAuth` middleware.
*/
router.get('/admin/login', [AdminSessionController, 'create']).as('admin.login')
router.post('/admin/login', [AdminSessionController, 'store']).as('admin.login.store')

router
  .group(() => {
    router.post('/admin/logout', [AdminSessionController, 'destroy']).as('admin.logout')
    router.get('/admin', [AdminVersionsController, 'index']).as('admin.versions.index')

    // People: users, private groups, rooms.
    router.get('/admin/users', [AdminUsersController, 'index']).as('admin.users.index')
    router.get('/admin/users/:id', [AdminUsersController, 'show']).as('admin.users.show').where('id', router.matchers.number())
    router.post('/admin/users/:id/block', [AdminUsersController, 'block']).as('admin.users.block')
    router.post('/admin/users/:id/unblock', [AdminUsersController, 'unblock']).as('admin.users.unblock')
    router.post('/admin/users/:id/logout', [AdminUsersController, 'logout']).as('admin.users.logout')
    router.post('/admin/users/:id/delete', [AdminUsersController, 'destroy']).as('admin.users.destroy')
    router.get('/admin/groups', [AdminGroupsController, 'index']).as('admin.groups.index')
    router.get('/admin/groups/:id', [AdminGroupsController, 'show']).as('admin.groups.show').where('id', router.matchers.number())
    router.post('/admin/groups/:id/rename', [AdminGroupsController, 'rename']).as('admin.groups.rename')
    router.post('/admin/groups/:id/owner', [AdminGroupsController, 'changeOwner']).as('admin.groups.owner')
    router.post('/admin/groups/:id/invite/reset', [AdminGroupsController, 'resetInvite']).as('admin.groups.inviteReset')
    router.post('/admin/groups/:id/invite/off', [AdminGroupsController, 'disableInvite']).as('admin.groups.inviteOff')
    router.post('/admin/groups/:id/members/:userId/delete', [AdminGroupsController, 'removeMember']).as('admin.groups.removeMember')
    router.post('/admin/groups/:id/delete', [AdminGroupsController, 'destroy']).as('admin.groups.destroy')
    router.get('/admin/rooms', [AdminRoomsController, 'index']).as('admin.rooms.index')
    router.post('/admin/rooms/:id/move', [AdminRoomsController, 'move']).as('admin.rooms.move')
    router.post('/admin/rooms/:id/unlock', [AdminRoomsController, 'removePassword']).as('admin.rooms.unlock')
    router.post('/admin/rooms/:id/delete', [AdminRoomsController, 'destroy']).as('admin.rooms.destroy')

    // Project settings (Google, YouTube, Telegram, limits…), rendered from the registry.
    router.get('/admin/notifications', [AdminNotificationsController, 'create']).as('admin.notifications.create')
    router.get('/admin/releases', [AdminReleasesController, 'index']).as('admin.releases.index')
    router.post('/admin/notifications', [AdminNotificationsController, 'store']).as('admin.notifications.store')
    router.get('/admin/settings', [AdminSettingsController, 'index']).as('admin.settings.index')
    router.post('/admin/settings/:section', [AdminSettingsController, 'update']).as('admin.settings.update')
    router.get('/admin/versions/create', [AdminVersionsController, 'create']).as('admin.versions.create')
    router.post('/admin/versions', [AdminVersionsController, 'store']).as('admin.versions.store')
    router.get('/admin/versions/:id/edit', [AdminVersionsController, 'edit']).as('admin.versions.edit')
    router.post('/admin/versions/:id', [AdminVersionsController, 'update']).as('admin.versions.update')
    router.post('/admin/versions/:id/block', [AdminVersionsController, 'block']).as('admin.versions.block')
    router.post('/admin/versions/:id/unblock', [AdminVersionsController, 'unblock']).as('admin.versions.unblock')
    router.post('/admin/versions/:id/delete', [AdminVersionsController, 'destroy']).as('admin.versions.destroy')

    /*
     * Emoji catalogue. Literal segments are registered before the `:id` routes
     * so `/admin/emojis/save` and `/admin/emojis/vibrations` are never swallowed
     * by the per-emoji delete route below.
     */
    router.get('/admin/emojis', [AdminEmojisController, 'index']).as('admin.emojis.index')
    router.post('/admin/emojis', [AdminEmojisController, 'store']).as('admin.emojis.store')
    router.post('/admin/emojis/save', [AdminEmojisController, 'update']).as('admin.emojis.update')

    router.get('/admin/emojis/vibrations', [AdminEmojisController, 'groups']).as('admin.emojis.groups')
    router.post('/admin/emojis/vibrations', [AdminEmojisController, 'storeGroup']).as('admin.emojis.groups.store')
    router
      .post('/admin/emojis/vibrations/:id', [AdminEmojisController, 'updateGroup'])
      .as('admin.emojis.groups.update')
      .where('id', router.matchers.number())
    router
      .post('/admin/emojis/vibrations/:id/toggle', [AdminEmojisController, 'toggleGroup'])
      .as('admin.emojis.groups.toggle')
      .where('id', router.matchers.number())
    router
      .post('/admin/emojis/vibrations/:id/delete', [AdminEmojisController, 'destroyGroup'])
      .as('admin.emojis.groups.destroy')
      .where('id', router.matchers.number())

    router
      .post('/admin/emojis/:id/delete', [AdminEmojisController, 'destroy'])
      .as('admin.emojis.destroy')
      .where('id', router.matchers.number())

    /*
     * Shared soundboard moderation. Read + rename + delete only — clips are
     * uploaded from the app, and the audio is immutable once stored.
     */
    router.get('/admin/memes', [AdminMemesController, 'index']).as('admin.memes.index')

    /* Event themes: uploaded theme files (colours, effects, a character). */
    router.get('/admin/themes', [AdminThemesController, 'index']).as('admin.themes.index')
    router.post('/admin/themes', [AdminThemesController, 'store']).as('admin.themes.store')
    router.post('/admin/themes/off', [AdminThemesController, 'off']).as('admin.themes.off')
    router
      .post('/admin/themes/:id/schedule', [AdminThemesController, 'schedule'])
      .as('admin.themes.schedule')
    router
      .post('/admin/themes/:id/activate', [AdminThemesController, 'activate'])
      .as('admin.themes.activate')
      .where('id', router.matchers.number())
    router
      .post('/admin/themes/:id/delete', [AdminThemesController, 'destroy'])
      .as('admin.themes.destroy')
      .where('id', router.matchers.number())
    router
      .get('/admin/themes/:id/download', [AdminThemesController, 'download'])
      .as('admin.themes.download')
      .where('id', router.matchers.number())

    /* Storage helpers: other servers that keep room videos. */
    router.get('/admin/storage', [AdminStorageHelpersController, 'index']).as('admin.storage.index')
    router.post('/admin/storage', [AdminStorageHelpersController, 'store']).as('admin.storage.store')
    router.get('/admin/storage/download', [AdminStorageHelpersController, 'download']).as('admin.storage.download')

    /* Media helpers: other servers that pass room cameras and live voice. */
    router.get('/admin/media', [AdminMediaHelpersController, 'index']).as('admin.media.index')
    router.post('/admin/media', [AdminMediaHelpersController, 'store']).as('admin.media.store')
    router.get('/admin/media/download', [AdminMediaHelpersController, 'download']).as('admin.media.download')
    router
      .post('/admin/media/:id', [AdminMediaHelpersController, 'update'])
      .as('admin.media.update')
      .where('id', router.matchers.number())
    router
      .post('/admin/media/:id/check', [AdminMediaHelpersController, 'check'])
      .as('admin.media.check')
      .where('id', router.matchers.number())
    router
      .post('/admin/media/:id/delete', [AdminMediaHelpersController, 'destroy'])
      .as('admin.media.destroy')
      .where('id', router.matchers.number())

    /* Devices: approve or block the phones and browsers that use the site. */
    router.get('/admin/devices', [AdminDevicesController, 'index']).as('admin.devices.index')
    router.get('/admin/usage', [AdminUsageController, 'index']).as('admin.usage.index')
    router.get('/admin/reports', [AdminReportsController, 'index']).as('admin.reports.index')
    router
      .post('/admin/reports/:id/status', [AdminReportsController, 'update'])
      .as('admin.reports.update')
      .where('id', router.matchers.number())
    router
      .post('/admin/devices/:id/status', [AdminDevicesController, 'update'])
      .as('admin.devices.update')
      .where('id', router.matchers.number())
    router
      .post('/admin/devices/:id/delete', [AdminDevicesController, 'destroy'])
      .as('admin.devices.destroy')
      .where('id', router.matchers.number())

    /* Database backup: runs, test the connection, run now. */
    router.get('/admin/backup', [AdminBackupController, 'index']).as('admin.backup.index')
    router.post('/admin/backup/test', [AdminBackupController, 'test']).as('admin.backup.test')
    router.post('/admin/backup/run', [AdminBackupController, 'run']).as('admin.backup.run')
    router
      .post('/admin/storage/:id', [AdminStorageHelpersController, 'update'])
      .as('admin.storage.update')
      .where('id', router.matchers.number())
    router
      .post('/admin/storage/:id/check', [AdminStorageHelpersController, 'check'])
      .as('admin.storage.check')
      .where('id', router.matchers.number())
    router
      .post('/admin/storage/:id/delete', [AdminStorageHelpersController, 'destroy'])
      .as('admin.storage.destroy')
      .where('id', router.matchers.number())
    router
      .post('/admin/memes/:id', [AdminMemesController, 'update'])
      .as('admin.memes.update')
      .where('id', router.matchers.number())
    router
      .post('/admin/memes/:id/delete', [AdminMemesController, 'destroy'])
      .as('admin.memes.destroy')
      .where('id', router.matchers.number())

    /*
     * Scraper source urls — the mirrors each scraped provider walks. One screen
     * for every provider; these domains rotate, so they are edited here rather
     * than hardcoded in the app.
     */
    router.get('/admin/sources', [AdminSourcesController, 'index']).as('admin.sources.index')
    router.post('/admin/sources/upload', [AdminSourcesController, 'upload']).as('admin.sources.upload')
    router.post('/admin/sources/check', [AdminSourcesController, 'checkAll']).as('admin.sources.check')
    router.post('/admin/sources/:id', [AdminSourcesController, 'update']).as('admin.sources.update').where('id', router.matchers.number())
    router.post('/admin/sources/:id/toggle', [AdminSourcesController, 'toggle']).as('admin.sources.toggle').where('id', router.matchers.number())
    router.post('/admin/sources/:id/version', [AdminSourcesController, 'useVersion']).as('admin.sources.version').where('id', router.matchers.number())
    router.post('/admin/sources/:id/delete', [AdminSourcesController, 'destroy']).as('admin.sources.destroy').where('id', router.matchers.number())
    router.post('/admin/sources/:id/restore', [AdminSourcesController, 'restore']).as('admin.sources.restore').where('id', router.matchers.number())
    router.post('/admin/sources/:id/test', [AdminSourcesController, 'test']).as('admin.sources.test').where('id', router.matchers.number())
    // Mirror urls of a source (shown inside its card).
    router.get('/admin/scrapers', ({ response }) => response.redirect('/admin/sources')).as('admin.scrapers.index')
    router.post('/admin/scrapers', [AdminScraperSitesController, 'store']).as('admin.scrapers.store')
    router
      .post('/admin/scrapers/:id', [AdminScraperSitesController, 'update'])
      .as('admin.scrapers.update')
      .where('id', router.matchers.number())
    router
      .post('/admin/scrapers/:id/toggle', [AdminScraperSitesController, 'toggle'])
      .as('admin.scrapers.toggle')
      .where('id', router.matchers.number())
    router
      .post('/admin/scrapers/:id/delete', [AdminScraperSitesController, 'destroy'])
      .as('admin.scrapers.destroy')
      .where('id', router.matchers.number())
  })
  .use(middleware.adminAuth())

/*
|--------------------------------------------------------------------------
| In-app browser proxy — the app's Browser screen loads sites through the
| server (sites see the server's IP). Off unless BROWSE_PROXY_KEY is set.
|--------------------------------------------------------------------------
*/
router.get('/browse/start', [BrowseController, 'start']).as('browse.start')
router.get('/browse/video', [BrowseController, 'video']).as('browse.video')
router.any('/browse/p/*', [BrowseController, 'proxy']).as('browse.proxy')
