import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { OAuth2Client } from 'google-auth-library'
import app from '@adonisjs/core/services/app'
import type { ApiClient } from '@japa/api-client'
import User from '#models/user'
import Group from '#models/group'
import GroupMember from '#models/group_member'
import { createGroup, forgetUser } from '#services/access'

/*
|--------------------------------------------------------------------------
| Shared helpers for the test suite
|--------------------------------------------------------------------------
|
| Tests never truncate tables between each other: the server keeps small
| in-memory caches (group membership, settings, devices, sources) keyed by
| id, and re-used ids would read stale entries. Instead every test makes its
| own users / groups / rooms with random names, so tests are independent of
| each other and of the order they run in.
*/

/** Every file a test stores under storage/ starts with this, so cleanup can find it. */
export const TEST_PREFIX = 'zztest'

export function uniq(): string {
  return randomBytes(5).toString('hex')
}

/** A room name whose slug (`zztest-<random>`) can never match a real file in storage/videos. */
export function roomName(): string {
  return `${TEST_PREFIX} ${uniq()}`
}

/*
|--------------------------------------------------------------------------
| Users and groups
|--------------------------------------------------------------------------
*/

export interface TestUser {
  user: User
  /** Bearer token for `client.get(...).bearerToken(token)`. */
  token: string
}

/** A user row + an API token, made directly (no Google round trip). */
export async function makeUser(fields: Partial<{ fullName: string; isBlocked: boolean }> = {}): Promise<TestUser> {
  const id = uniq()
  const user = await User.create({
    email: `user-${id}@test.local`,
    fullName: fields.fullName ?? `User ${id}`,
    googleSub: `sub-${id}`,
    password: `pw-${id}`,
    isBlocked: fields.isBlocked ?? false,
  })
  const token = await User.accessTokens.create(user, ['*'], { expiresIn: '1 day' })
  return { user, token: token.value!.release() }
}

/** A user who owns a fresh group. */
export async function makeOwner(): Promise<TestUser & { group: Group }> {
  const made = await makeUser()
  const group = await createGroup(`Group ${uniq()}`, made.user)
  return { ...made, group }
}

/** A new user added to [group] as a plain member. */
export async function makeMember(group: Group): Promise<TestUser> {
  const made = await makeUser()
  await GroupMember.create({ groupId: group.id, userId: made.user.id, role: 'member' })
  forgetUser(made.user.id)
  return made
}

/*
|--------------------------------------------------------------------------
| Rooms
|--------------------------------------------------------------------------
*/

/** Creates an `empty` room (no video, no network) through the API and returns its JSON. */
export async function createEmptyRoom(
  client: ApiClient,
  token: string,
  groupId: number,
  extra: Record<string, unknown> = {}
): Promise<any> {
  const response = await client
    .post('/api/rooms')
    .bearerToken(token)
    .json({ groupId, name: roomName(), roomType: 'empty', ...extra })
  response.assertStatus(200)
  return response.body().data.room
}

/** Creates an `upload` room from the tiny fixture video and returns its JSON. */
export async function createUploadRoom(client: ApiClient, token: string, groupId: number): Promise<any> {
  const response = await client
    .post('/api/rooms')
    .bearerToken(token)
    .field('groupId', String(groupId))
    .field('name', roomName())
    .field('roomType', 'upload')
    .file('video', await tinyVideo())
  response.assertStatus(200)
  return response.body().data.room
}

/*
|--------------------------------------------------------------------------
| Files
|--------------------------------------------------------------------------
*/

const FIXTURES = app.tmpPath('test-fixtures')

/** A few bytes with a real MP4 header (`ftyp`), so it passes as a video. */
export async function tinyVideo(name = 'tiny.mp4'): Promise<string> {
  await mkdir(FIXTURES, { recursive: true })
  const path = app.tmpPath('test-fixtures', name)
  const header = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0])
  await writeFile(path, Buffer.concat([header, Buffer.from('mp42isom'), Buffer.alloc(64, 1)]))
  return path
}

/** A plain text file, for "not a video" checks. */
export async function textFile(name = 'notes.txt'): Promise<string> {
  await mkdir(FIXTURES, { recursive: true })
  const path = app.tmpPath('test-fixtures', name)
  await writeFile(path, 'not a video')
  return path
}

/** Folders under storage/ the suite may write to. Only `zztest*` files are ever deleted. */
const STORAGE_DIRS = ['videos', 'apks', 'subtitles']

/** Deletes every file the suite left under storage/ (names starting with the test prefix) and its fixtures. */
export async function removeTestFiles(): Promise<void> {
  for (const dir of STORAGE_DIRS) {
    const folder = app.makePath('storage', dir)
    const names = await readdir(folder).catch(() => [] as string[])
    for (const name of names) {
      if (name.startsWith(TEST_PREFIX)) await rm(app.makePath('storage', dir, name), { force: true })
    }
  }
  await rm(FIXTURES, { recursive: true, force: true })
}

/*
|--------------------------------------------------------------------------
| Google sign-in fake
|--------------------------------------------------------------------------
|
| `#services/google_auth` verifies ID tokens with google-auth-library's
| OAuth2Client, which fetches Google's keys over the network. The suite
| replaces that one method: a token made by `googleToken()` yields its
| payload, anything else is rejected — exactly what the real call does with
| a bad token. Everything after it (issuer / verified email checks, user
| creation, our own token) is the real server code.
*/

const googleTokens = new Map<string, Record<string, unknown>>()

export function installGoogleFake(): void {
  ;(OAuth2Client.prototype as any).verifyIdToken = async function (options: { idToken: string }) {
    const payload = googleTokens.get(options.idToken)
    if (!payload) throw new Error('fake google: token not recognised')
    return { getPayload: () => payload }
  }
}

/** A fake Google ID token for a new identity. Override payload fields to test rejections. */
export function googleToken(payload: Record<string, unknown> = {}) {
  const id = uniq()
  const full = {
    iss: 'https://accounts.google.com',
    sub: `google-${id}`,
    email: `google-${id}@test.local`,
    email_verified: true,
    name: `Google ${id}`,
    picture: null,
    ...payload,
  }
  const idToken = `fake-google-id-token-${id}-${randomBytes(8).toString('hex')}`
  googleTokens.set(idToken, full)
  return { idToken, sub: String(full.sub), email: String(full.email), name: full.name as string | null }
}

/*
|--------------------------------------------------------------------------
| Sockets
|--------------------------------------------------------------------------
*/

/**
 * Attaches the room socket server to the test HTTP server. In the app this is
 * done by `SocketProvider`, which only runs in the `web` environment.
 */
export async function bootSockets(): Promise<string> {
  const server = await app.container.make('server')
  const node = server.getNodeServer()
  if (!node) throw new Error('The test HTTP server is not running')
  const { boot } = await import('#start/socket')
  boot(node as any)
  return `http://${process.env.HOST}:${process.env.PORT}`
}

/**
 * Drops every socket connection (the socket server itself stays up for the
 * next test) and forgets the rooms they were in. A room whose last viewer
 * left is kept in memory for five minutes by a timer; `dropRoom` cancels it,
 * otherwise the test process would stay alive that long.
 */
export async function disconnectSockets(roomSlugs: string[] = []): Promise<void> {
  const { io, dropRoom } = await import('#start/socket')
  io?.disconnectSockets(true)
  for (const slug of roomSlugs) dropRoom(slug)
  // Chat lines waiting to be written for replay: write them now, not after the run.
  const { flushRoomEvents } = await import('#services/room_events')
  await flushRoomEvents()
}

/** End of the run: stops the socket server so no handle keeps the process alive. */
export async function closeSockets(): Promise<void> {
  const { io } = await import('#start/socket')
  if (!io) return
  io.disconnectSockets(true)
  await new Promise<void>((done) => io.close(() => done()))
}
