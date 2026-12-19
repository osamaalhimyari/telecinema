# TeleCinema storage helper

A small separate server that keeps room videos on its own disk, so the main
TeleCinema server's disk and traffic are not used.

Once a helper is added in the main admin, every video downloaded from a link
goes by itself to the switched-on helper with the most free space. The helper
fetches the link itself and viewers load the video straight from it. When no
helper can take a download, the main server keeps it as before.

| | Main server | Helper |
|---|---|---|
| Rooms, sync, chat, episodes, accounts | Yes | No |
| Downloads the video from the link | Only when no helper can | Yes |
| Keeps the video file | Only when no helper can | Yes |
| Sends the video to viewers | No (redirects them with a short-lived link) | Yes |

Plain Node.js 20 or newer. No packages, no database.

## Before choosing a host

| Check | Why |
|---|---|
| Runs Node.js | The helper is a Node app. |
| Does not cut long requests or long-running work | A 3 GB download takes many minutes. |
| Serves over HTTPS | The main site is HTTPS; browsers won't load video from plain HTTP on an HTTPS page. |
| Its terms allow this account | Some hosts forbid several accounts, mainly on free plans. |

## Get the files

The helper lives inside the main project (`helpers/storage`). Download it as a
zip from the main admin: **Storage servers → Download the helper**. The zip has
no `.env`, so the key is never in it.

## Install

| Step | Where | What |
|---|---|---|
| 1 | Hosting panel | Create a site with its own address, for example `s1.your-domain.com`. |
| 2 | Your PC | Make a key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| 3 | This folder | Copy `.env.example` to `.env` and fill in `HELPER_KEY` (the key), `MAX_BYTES` (how much disk it may use, in bytes) and `MAIN_ORIGIN` (the main site's address). |
| 4 | Hosting panel | Upload `server.mjs`, `package.json`, `web.config` and `.env` into the site's root (`wwwroot`), or use Git deploy below and upload only `.env`. |
| 5 | Browser | Open the helper's address. It should answer `{"app":"telecinema-helper"}`. |
| 6 | Main admin → Storage servers | Add the address and the same key. The page should show its free space. |

To add more space later, repeat with another account.

Logs are in `logs/` on the helper (switched on in `web.config`). Videos are in
`files/`; the traffic counters are in `files/.stats.json`.

## Update from GitHub (MonsterASP Git deploy)

This is the older way, for a helper that was installed from its own GitHub
repo. To update without it, download the zip again from the main admin and
upload `server.mjs`, `package.json` and `web.config` over the old ones.

| Step | Where | What |
|---|---|---|
| 1 | Control Panel → Websites → the helper's site → **Git deploy** | Paste this repo's HTTPS address (ending in `.git`). A private repo also needs a GitHub personal access token. |
| 2 | Same page | **Load**, choose `main`, type **Static**, then **Enable Git deploy**. |
| 3 | Same page → **Protected files** | Add `.env` and `files/` (one per line), so the key and the videos are never touched. |
| 4 | Same page | **Pull latest**, then **Publish**. Do this after every change. |
| 5 | Optional (Premium plan) | **Deploy on push** plus the GitHub webhook the page shows, so every push publishes by itself. |

Put `.env` on the site by hand once (it is not in the repo). After a publish,
open the helper's address; if it still runs the old code, restart the site in
the Control Panel.

## Run by hand (for testing)

```bash
HELPER_KEY=... MAX_BYTES=21474836480 MAIN_ORIGIN=http://localhost:3333 PORT=3400 node server.mjs
```

`HELPER_ALLOW_PRIVATE=true` lets it download from local addresses. It is for
local testing only; never set it on a real host.

## Removing a helper

| Step | What |
|---|---|
| 1 | Switch it off in the admin, so no new downloads go to it. |
| 2 | Delete or re-download the rooms' videos that live on it. |
| 3 | Remove it in the admin once it holds no room videos (the admin refuses before that). |

## What it answers

Orders from the main server are signed with the key (HMAC-SHA256 over the
method, path, time and body). Video links for viewers are signed over the file
name and an expiry time (6 hours); a video that is already playing is not cut
when the link expires.

| Address | Who | What |
|---|---|---|
| `GET /status` | Main server | Space, files, running downloads, traffic (this month and in total). |
| `POST /jobs` | Main server | Start downloading a link. |
| `GET /jobs/:id` | Main server | Progress and result. |
| `DELETE /jobs/:id` | Main server | Cancel. |
| `GET /files` | Main server | List stored files. |
| `DELETE /files/:name` | Main server | Delete a stored file. |
| `GET /v/:name?exp=…&sig=…` | Viewers | The video, with seeking. |
"# telecCinema-helper" 
"# telecCinema-helper" 
