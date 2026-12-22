import vine from '@vinejs/vine'

/**
 * Validator for the "Create room" form. A room's video arrives one of three
 * ways, picked through `roomType`:
 *
 *   - `upload`   — an uploaded file (validated separately in the controller
 *                  via `request.file()`, since file rules live outside Vine)
 *   - `download` — a `videoUrl` the server downloads itself
 *   - `torrent`  — a `magnet` URI the server streams from a BitTorrent swarm
 *
 * The "matching field is present" rule is enforced in the controller — Vine
 * cannot see the uploaded file, so all source-related fields stay optional
 * here and the controller decides which one each `roomType` requires.
 *
 * `password` is optional — an empty field is converted to `null` by the
 * bodyparser and leaves the room open to everyone.
 */
export const createRoomValidator = vine.create({
  // The group the room goes into. Required for signed-in users (checked in
  // the controller, which also verifies membership).
  groupId: vine.number().withoutDecimals().positive().nullable().optional(),
  // Long enough for `Show — S1E1 (Episode name)`; the room keeps the show part
  // as its name (see Room.splitEpisodeTitle).
  name: vine.string().minLength(2).maxLength(160),
  password: vine.string().minLength(4).maxLength(64).nullable().optional(),
  roomType: vine.enum(['upload', 'download', 'torrent', 'youtube', 'tv', 'local', 'empty', 'stream']),
  // `stream` from a source script: its key and the result's ref (to get a
  // fresh link later). A pasted stream link sends neither.
  streamSource: vine.string().trim().maxLength(64).nullable().optional(),
  streamRef: vine.string().maxLength(4096).nullable().optional(),
  // `empty` rooms: how their videos are added (`stream` stays for good).
  videoMode: vine.enum(['stream', 'download']).nullable().optional(),
  videoUrl: vine.string().trim().maxLength(2048).nullable().optional(),
  magnet: vine.string().trim().maxLength(8192).nullable().optional(),
  reactions: vine.string().nullable().optional(),
  category: vine.string().trim().maxLength(40).nullable().optional(),
  imdbId: vine.string().trim().maxLength(20).nullable().optional(),
  // Max video height for a server-side YouTube download (e.g. 1080). Ignored by
  // the other source types; the downloader picks the best format <= this height.
  maxHeight: vine.number().min(144).max(4320).nullable().optional(),
  // Poster image URL of the movie/series this room plays, captured from the
  // catalogue. Stored as the room's thumbnail; when absent, a random built-in
  // placeholder is assigned instead.
  thumbnail: vine.string().trim().url().maxLength(2048).nullable().optional(),
})
