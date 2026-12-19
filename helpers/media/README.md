# TeleCinema media helper

A small separate server that passes room cameras and live voice between the
members of a room, so that traffic does not go through the main TeleCinema
server.

Once a media helper is added in the main admin, a room that starts using a
camera or the microphone is given the least busy media helper at that moment.
When the cameras and microphones stop, the room lets it go, and the next time
the choice is made again. When no media helper answers, cameras and voice go
through the main server as before.

| | Main server | Media helper |
|---|---|---|
| Rooms, sync, chat, emojis, accounts | Yes | No |
| Cameras and live voice | Only when no media helper can | Yes |
| The movie itself | No (storage helpers) | No |

Node.js 20 or newer. One package (socket.io), already inside the download
from Admin → Media servers, so nothing has to be installed on the host.

## Before choosing a host

| Check | Why |
|---|---|
| Runs Node.js | The helper is a Node app. |
| Allows WebSockets | Members stay connected to it during a call. |
| Serves over HTTPS | The main site is HTTPS. |

## Install

| Step | Where | What |
|---|---|---|
| 1 | Main admin → Media servers | Press **Download helper** and unzip it. |
| 2 | Hosting panel | Create a site with its own address, for example `m1.your-domain.com`, and switch WebSockets on. |
| 3 | Unzipped folder | Copy `.env.example` to `.env`; fill in `HELPER_KEY` (make one with **Generate key** in the admin) and `MAIN_ORIGIN` (the main site's address). |
| 4 | Hosting panel | Upload everything in the folder (with `node_modules` and `.env`) into the site's root (`wwwroot`). |
| 5 | Browser | Open the helper's address. It should answer `{"app":"telecinema-media-helper"}`. |
| 6 | Main admin → Media servers | Add the address and the same key. |

Logs are in `logs/`. The traffic counters are in `data/.stats.json`.

## Run by hand (for testing)

```
npm install
HELPER_KEY=<64 hex chars> MAIN_ORIGIN=http://localhost:3333 PORT=3410 node server.mjs
```
