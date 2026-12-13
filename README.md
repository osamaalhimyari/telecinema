# TeleCinema (server and website)

Watch the same video together, in sync, from anywhere. This repo is the
**AdonisJS** server: the website, the REST API used by the mobile app, the
Socket.IO realtime layer and the admin dashboard.

The Flutter app lives in its own repo (`telecinema-app`) and speaks the same
API and realtime protocol, so website and app users share the same rooms.

## Features

### Rooms and playback

- **Synced playback**: the server holds the playhead. Play, pause, seek and
  speed apply to everyone in the room. A slow viewer makes the room wait, then
  everyone resumes together. Any viewer can ask for a resync.
- **Room sources**

  | Source | What the server does |
  | --- | --- |
  | Upload | Stores a video file uploaded from the device. |
  | Download link | Downloads the file in the background, with progress. |
  | Magnet / torrent | Streams from a magnet link. |
  | Stream | Plays a direct video link (mp4 or m3u8) without saving it. |
  | YouTube | Plays a YouTube link through yt-dlp. |
  | Telegram | Plays a public Telegram post link. |
  | Local file | Each viewer plays their own copy of the file; the server only keeps the room in sync. |
  | Empty | Creates the room with no video; the host adds one later. |

- **Google Drive** share links are turned into the direct file link
  automatically.
- **Several videos (episodes) in one room**: add by file or by link, rename,
  delete, previous / next, and "stopped at" position per video.
- **Delete the video only** and keep the room.
- **Bookmarks** in a room, and keyboard shortcuts for the player on the
  website.
- **Downloads page**: progress of the server's downloads, and "Save to
  device" for a finished video.
- **Live TV rooms** are created and played in the app; on the website such a
  room offers chat, reactions and voice.
- **Host controls**: host-only playback, ready check, room settings, password,
  move the room to another group.
- **Schedule a watch time** with "Coming / Later" answers and a reminder
  notification.
- **Share**: invite link, QR code, and a "share a copy" link that gives another
  group its own copy of the room.
- **Subtitles**: upload `.srt` / `.vtt`, or search and download from
  OpenSubtitles.

### Social

- Live chat with typing indicator and rate limiting.
- Emoji reactions (8 per room, chosen by the host) and reaction replay.
- Voice messages, push-to-talk, voice call and video.
- Raise hand, soundboard (shared sound clips), quick messages.
- Viewer list and live viewer count.

### Catalogue

- Browse and search movies and series (IMDb data), with genres and sorting.
- Title pages with seasons and episodes, and a **Use** button that creates a
  room for that title.
- **Sources**: scripts that find the video links of a title on one site. The
  server ships four (TopCinema, EgyBest, iwaatch, torrents); whether one
  returns links depends on that site being reachable. More are added
  from the admin by uploading a script; the buttons appear by themselves on the
  website and in the app.
- Favorites and recent releases.
- **Release alerts**: a favorited series notifies on a new episode, and a
  favorited movie on its cinema or digital release day. Each title can be
  muted. Alerts carry a picture.

### Groups and accounts

- Sign in with Google.
- Groups with invite links and codes, members, an owner, and public groups.
- Rooms belong to a group; only its members can open them.
- Language (Arabic / English, with RTL) and theme (light / dark) are saved on
  the account.
- Invite and share links open in the app when it is installed ("Open in the
  app"), and the website offers the Android app download.

### Notifications

- Push notifications through Firebase Cloud Messaging, to the app and to the
  website.
- Watch invites, scheduled-room reminders and release alerts, in the user's
  language. Group notifications can be muted.

### In-app browser proxy

- The app's browser loads pages through this server.
- Ad blocking: requests to a list of about 3,500 ad hosts are dropped. The
  list can be switched off or extended from the admin.

### Admin dashboard (`/admin`)

| Page | What it does |
| --- | --- |
| Users | List, block, sign out, delete. |
| Groups | Rename, change owner, remove members, reset or turn off invites. |
| Rooms | Move, unlock, delete. |
| Emojis | Emoji catalogue and vibration patterns. |
| Memes | Sound clips for the soundboard. |
| Sources | Upload, test, turn on or off, restore or delete source scripts. |
| App versions | Upload an APK, block a version, serve the in-app update. |
| Send notification | To everyone, a group or one user, with an uploaded image and a live preview. |
| Release alerts | The list of alerts that were sent. |
| Settings | Google sign-in, security, YouTube, stream, Telegram, uploads, subtitles, browser, chat, notifications, app. |

## Stack

| Concern | Choice |
| --- | --- |
| Framework | AdonisJS (TypeScript), Node.js 24 or newer |
| Realtime | Socket.IO on the same HTTP server |
| Views | Edge templates, plain JavaScript and CSS |
| Database | Lucid ORM: SQLite for development, MySQL in production |
| Media | ffmpeg (HLS), yt-dlp (YouTube), HTTP range streaming |
| Push | Firebase Cloud Messaging |

## Getting started

```bash
npm install
cp .env.example .env        # then fill it in
node ace generate:key
node ace migration:run
npm run dev                 # http://localhost:3333
```

Create the first admin by setting `ADMIN_BOOTSTRAP_EMAIL` and
`ADMIN_BOOTSTRAP_PASSWORD` in `.env`, then:

```bash
node ace db:seed --files=./database/seeders/admin_seeder.ts --force
```

### Environment

| Variable | Meaning |
| --- | --- |
| `APP_URL` | The public address of the site. Links in notifications are built from it, so it must be the real `https://` address in production. |
| `APP_KEY` | Secret key. |
| `DB_CONNECTION` | `sqlite` or `mysql`, with `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_DATABASE` for MySQL. |
| `BROWSE_PROXY_KEY` | Access key for the in-app browser proxy. |
| `ADMIN_BOOTSTRAP_EMAIL`, `ADMIN_BOOTSTRAP_PASSWORD` | Used once by the admin seeder. |

Everything else (Google client IDs, Firebase key, YouTube cookies, upload
limits, chat limits) is set from **Admin → Settings**.

## Build and deploy

```bash
npm run build               # output in ./build
cd build && npm ci --omit=dev
node bin/server.js
```

After uploading a new build, run the migrations on the production database:

```bash
node ace migration:run --force
```

Keep the `storage` folder on a disk that survives redeploys. It holds the
videos, subtitles, uploaded source scripts and notification pictures.

## Project layout

```
app/controllers        website, API and admin controllers
app/services           downloads, torrents, HLS, sources, push, release alerts
app/services/sources   the engine that loads and runs source scripts
resources/sources      the built-in source scripts
resources/adblock      the ad host list
resources/views        Edge pages (website and admin)
resources/lang         Arabic and English strings
public/js, public/css  website scripts and styles
start/routes.ts        all routes
start/socket.ts        the realtime protocol
database/migrations    schema
```
