# Tests

Automated tests for the server, run with Japa (the AdonisJS test runner).

## Run

```sh
npm test                               # everything (about 25 s)
node ace test unit                     # only the unit suite
node ace test functional               # only the API suite
node ace test --files="rooms"          # one file (matches the file name)
node ace test --tests="rename"         # one test, by its title
TEST_DB_DRY_RUN=1 node ace test        # print which database would be used, then stop
```

Always start tests through `npm test` / `node ace test`. Never run
`node ace migration:run` (or any other ace command) "for the tests": those read
`.env`, not `.env.test`.

## The database guard

`.env` on a developer machine can point at the live MySQL database, and
`tmp/db.sqlite3` is the local dev database. The suite deletes and re-creates
its database on every run, so it only ever runs on its own file,
`tmp/test.sqlite3`. Three places make sure of it:

| Where | What it does |
| --- | --- |
| `bin/test.ts` | Sets `DB_CONNECTION=sqlite` and `SQLITE_FILE=tmp/test.sqlite3` in the process before the app boots. Process variables win over every `.env` file. |
| `config/database.ts` | Under `NODE_ENV=test`, throws while the config is read if the connection is not sqlite or the file is `db.sqlite3`. |
| `tests/bootstrap.ts` | Reads the resolved config (what Lucid will really use) before any hook or test; if it is not sqlite on `tmp/test.sqlite3`, prints why and exits. Prints one `database guard OK` line otherwise. |

`.env.test` also sets every variable the app reads (dummy values, no secrets),
so nothing falls through to `.env`. A new variable in `start/env.ts` should get
a line there too.

`SQLITE_FILE` is an ordinary optional setting: when it is not set, sqlite uses
`tmp/db.sqlite3` as before.

## What a run does

1. Deletes `tmp/test.sqlite3` and runs every migration on it, in the test
   process (`database/schema.ts` is not regenerated).
2. Replaces the Google ID-token check (`OAuth2Client.verifyIdToken`) with a
   fake: tokens made by `googleToken()` are accepted, anything else is refused.
3. Starts the HTTP server on `127.0.0.1:3399` and runs the tests against it.
4. Deletes the files it stored under `storage/` (their names start with
   `zztest`) and its fixtures in `tmp/test-fixtures`.

Nothing leaves the machine: no downloads, no third-party APIs, no push
notifications (none of those is configured in `.env.test`).

## Layout

| Path | Holds |
| --- | --- |
| `tests/bootstrap.ts` | The guard, the plugins, database setup, cleanup. |
| `tests/helpers.ts` | `makeUser`, `makeOwner`, `makeMember`, `createEmptyRoom`, `createUploadRoom`, `googleToken`, `tinyVideo`, socket helpers. |
| `tests/unit/*.spec.ts` | Pure logic: version comparing, APK file picking, device helpers, room privileges. |
| `tests/functional/*.spec.ts` | Real HTTP requests (and socket connections) against the test server. |

## Adding a test

Create `tests/functional/<area>.spec.ts` (or `tests/unit/...`):

```ts
import { test } from '@japa/runner'
import { createEmptyRoom, makeMember, makeOwner } from '#tests/helpers'

test.group('Rooms / something', () => {
  test('a member sees the room', async ({ client, assert }) => {
    const owner = await makeOwner() // { user, token, group }
    const member = await makeMember(owner.group) // { user, token }
    const room = await createEmptyRoom(client, owner.token, owner.group.id)

    const response = await client.get(`/api/rooms/${room.slug}`).bearerToken(member.token)
    response.assertStatus(200)
    assert.equal(response.body().data.room.id, room.id)
  })
})
```

Rules that keep the suite independent of the order tests run in:

- Every test makes its own users, groups and rooms with the helpers (random
  names). Tables are not truncated between tests: the server caches group
  membership, settings, devices and sources in memory by id, and re-used ids
  would read stale entries.
- A test that changes a setting (`saveSetting`) puts it back in a teardown, and
  calls the matching "forget" function (`forgetDevices`, `invalidateSources`).
- Rooms that need a video use `createUploadRoom` (a tiny fake MP4). Room names
  come from `roomName()`, so their files start with `zztest` and can never
  overwrite a real file in `storage/videos`. Other room types (`download`,
  `torrent`, `youtube`, `stream`) reach the network: do not create them in
  tests.
- A file a test stores under `storage/` must start with `TEST_PREFIX`.
- Socket tests call `disconnectSockets([slug, ...])` in their teardown; a room
  left in memory keeps a five-minute timer and the run would not end.
