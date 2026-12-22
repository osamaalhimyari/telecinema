import { DateTime } from 'luxon'
import { BaseModel, column, computed, beforeCreate, afterCreate } from '@adonisjs/lucid/orm'

/**
 * The built-in placeholder artwork under `public/thumbnails/`. A room with no
 * real poster gets one of these at random (see {@link Room.assignDefaultThumbnail}).
 */
const PLACEHOLDER_THUMBNAILS = ['city.svg', 'nature.svg', 'ocean.svg', 'space.svg']

/**
 * Room model represents a single watch-party room. Each room is bound to
 * exactly one video file and one thumbnail image. The `slug` is used both
 * for the public URL (/room/:slug) and as the Socket.io room identifier.
 */
/**
 * `Show — S1E1 (Pilot)` → the show's name and the episode's title; null when
 * the name does not end with an episode number after a long dash. Accepts the
 * numbers the apps write: `S01E02`, `S1E2`, `S1-E2`, `E02`.
 */
export function splitEpisodeFromName(full: string): { name: string; episodeTitle: string } | null {
  const m = /^(.{2,}?)\s+—\s+((?:S\d{1,3}\s*[-_. ]?\s*)?E\d{1,4}(?!\d).*)$/i.exec(full.trim())
  if (!m) return null
  return { name: m[1].trim(), episodeTitle: m[2].trim().slice(0, 120) }
}

export default class Room extends BaseModel {
  /**
   * When a room is created without an explicit thumbnail (the common case for
   * user-made rooms that carry no movie/series poster), give it one of the four
   * built-in SVG placeholders at random — so every room shows artwork instead of
   * a blank tile. A real poster URL passed at creation is left untouched.
   */
  @beforeCreate()
  static assignDefaultThumbnail(room: Room) {
    if (!room.thumbnailFilename) {
      const i = Math.floor(Math.random() * PLACEHOLDER_THUMBNAILS.length)
      room.thumbnailFilename = PLACEHOLDER_THUMBNAILS[i]
    }
  }

  /**
   * A series room is named after the show only: a name that arrives as
   * `Breaking Bad — S1E1 (Pilot)` (how the app and the site name a room made
   * from an episode) is split into the room's name `Breaking Bad` and its
   * first video's title `S1E1 (Pilot)`. Done here because rooms are created
   * from many places (uploads, link / torrent / YouTube jobs). Runs before
   * [announce], so the notification carries the short name.
   */
  @beforeCreate()
  static splitEpisodeTitle(room: Room) {
    if (room.episodeTitle || room.category === 'movies') return
    const parts = splitEpisodeFromName(room.name ?? '')
    if (!parts) return
    room.name = parts.name
    room.episodeTitle = parts.episodeTitle
  }

  /**
   * A new room in a group: push-notify the other members (no-op until
   * notifications are configured). Hooked here because rooms are created from
   * many places (uploads, link / torrent / YouTube jobs, copies). Never blocks
   * or fails the creation.
   */
  @afterCreate()
  static announce(room: Room) {
    void import('#services/push').then((push) => push.notifyRoomCreated(room)).catch(() => {})
  }

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  @column()
  declare slug: string

  @column()
  declare videoFilename: string

  @column()
  declare thumbnailFilename: string

  /**
   * Source of the room's video. Rooms are created as one of these types:
   * `upload` and `download` both end up as a file under `storage/videos/`,
   * `torrent` streams a file out of a BitTorrent swarm (via WebTorrent) served
   * over `/stream/:slug`, and `youtube` streams a YouTube watch URL resolved to
   * a direct googlevideo stream and proxied over `/youtube/:slug`.
   *
   * `external` (an iframe embed URL) is a **legacy** type: existing rows still
   * render, but it can no longer be created — the create form offers only
   * upload, download, torrent and youtube.
   *
   * `local` is a "play locally" room: the video is not required on the server —
   * every viewer plays their own on-device copy and only playback controls are
   * synced. A `local` room MAY still carry a `videoFilename` when the creator
   * opted to also upload it, so viewers without the file can stream online.
   *
   * `empty` is a room created before it has a video (e.g. from a title page):
   * the host adds the first video later (POST /api/rooms/:slug/source), and
   * the room then becomes that video's type.
   */
  @column()
  declare roomType: 'upload' | 'download' | 'external' | 'torrent' | 'youtube' | 'tv' | 'local' | 'empty' | 'stream'

  /**
   * For legacy `external` rooms, the third-party player iframe URL; for
   * `youtube` rooms, the YouTube **watch** URL the `/youtube/:slug` proxy
   * resolves to a direct stream. Null for the file/torrent types.
   */
  @column()
  declare externalUrl: string | null

  /**
   * Magnet URI for `torrent` rooms — the source swarm the server streams from.
   * Never serialized: clients stream through `/stream/:slug` and never need the
   * raw magnet. Null for every other room type.
   */
  @column({ serializeAs: null })
  declare magnet: string | null

  /**
   * For `torrent` rooms, the directory under `storage/torrents/` where the
   * swarm's pieces are cached on disk — WebTorrent names it after the torrent's
   * own `name`. Kept so the cached files can be deleted by path when the room
   * is removed, even when the live swarm is no longer in memory to tear down
   * (e.g. after a server restart). Never serialized; null for every other type.
   */
  @column({ serializeAs: null })
  declare torrentDir: string | null

  /**
   * Filename of an uploaded subtitle file (SRT/VTT) for a room. Stored under
   * `storage/subtitles/` and served via `/subtitles/:filename`. File rooms
   * load it as an external subtitle track; legacy external rooms render it as
   * an overlay on the iframe (cross-origin embeds cannot host a `<track>`).
   */
  @column()
  declare subtitleFilename: string | null

  /**
   * Shared subtitle display settings, synchronized across every client in the
   * room (like {@link subtitleFilename} itself). Updated over the socket via
   * `set_subtitle_settings` and broadcast as `subtitle_settings_changed`.
   *
   *  - `subtitleOffset` — seconds to shift cues (+later / -earlier), clamped
   *    to [-60, 60]. Reset to 0 whenever the subtitle (or source) changes.
   *  - `subtitleWeight` — font weight 100..900 (500 = default).
   *  - `subtitleSize`   — font size in px (16 = default).
   */
  @column()
  declare subtitleOffset: number

  @column()
  declare subtitleWeight: number

  @column()
  declare subtitleSize: number

  /**
   * Scrypt hash of the room password, or null for open rooms. Never
   * serialized so it cannot leak into a rendered page or JSON response.
   */
  @column({ serializeAs: null })
  declare passwordHash: string | null

  /**
   * True for rooms created through the upload flow, false for seeded rooms.
   */
  @column()
  declare isUserCreated: boolean

  @column()
  declare viewCount: number

  @column()
  declare category: string | null

  /**
   * IMDB id of the title this room plays (e.g. `tt1190634`), captured when the
   * room is created from the Browse catalogue. Powers the in-room "Download
   * subtitle" search against OpenSubtitles. Null for manually created rooms.
   */
  @column()
  declare imdbId: string | null

  /**
   * Title of this room's first video when it is an episode (`S1E1 (Pilot)`),
   * so the name can be the show alone. Becomes episode #1's title when a
   * second video is added. Null for movies and for older rooms.
   */
  @column()
  declare episodeTitle: string | null

  /**
   * The private group this room belongs to. Only members of that group can
   * list, open, stream or join it. Null only on databases migrated mid-way;
   * every new room is created with one.
   */
  @column()
  declare groupId: number | null

  /** The user who created the room; null for rooms made before accounts. */
  @column()
  declare createdBy: number | null

  @column()
  declare reactions: string | null

  /** Only the creator and the group owner may play / pause / seek / change speed. */
  @column({ consume: (v) => !!v })
  declare hostOnly: boolean

  /** Per-member privileges JSON (see app/services/room_permissions.ts); null = defaults. */
  @column({ serializeAs: null })
  declare memberPermissions: string | null

  /** Where the group stopped (seconds), saved when playback pauses or the room empties. */
  @column()
  declare lastPosition: number | null

  @column.dateTime({ serializeAs: null })
  declare lastPositionAt: DateTime | null

  /** Scheduled watch time (UTC); the group is reminded shortly before it. */
  @column.dateTime()
  declare startsAt: DateTime | null

  /** When the reminder for `startsAt` went out; null = not sent yet. */
  @column.dateTime({ serializeAs: null })
  declare reminderSentAt: DateTime | null

  /** Series rooms: the episode the room plays now (`room_episodes.id`); null = no episodes. */
  @column()
  declare currentEpisodeId: number | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  /**
   * Human-readable relative creation time, e.g. "2h ago", "3d ago".
   */
  @computed()
  get createdAgo(): string {
    const diff = -this.createdAt.diffNow('seconds').seconds
    if (diff < 60) return 'just now'
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
    if (diff < 2592000) return `${Math.floor(diff / 86400)}d ago`
    if (diff < 31536000) return `${Math.floor(diff / 2592000)}mo ago`
    return `${Math.floor(diff / 31536000)}y ago`
  }

  /**
   * Whether the room is password protected. Safe to expose to templates —
   * it reveals only that a password exists, never the hash itself.
   */
  @computed()
  get viewCountLabel(): string {
    const n = this.viewCount
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M views`
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k views`
    if (n === 1) return '1 view'
    return `${n} views`
  }

  @computed()
  get reactionsList(): string[] {
    if (!this.reactions) return ['👍', '❤️', '😂', '😮', '🎉', '🔥']
    try {
      const parsed = JSON.parse(this.reactions)
      if (Array.isArray(parsed) && parsed.length > 0) return parsed.slice(0, 8)
    } catch { /* fall through */ }
    return ['👍', '❤️', '😂', '😮', '🎉', '🔥']
  }

  @computed()
  get hasPassword(): boolean {
    return this.passwordHash !== null && this.passwordHash !== ''
  }

  /**
   * Magnet URI, exposed to clients ONLY for torrent rooms. The app streams
   * torrents on-device (each client adds this magnet to its own embedded
   * engine) rather than through the server, so unlike the raw `magnet` column
   * (serializeAs: null) this computed value is sent in API responses. Null for
   * every non-torrent room.
   */
  @computed()
  get magnetUri(): string | null {
    return this.roomType === 'torrent' ? this.magnet : null
  }
  /** `stream` rooms: `mp4` or `hls`. */
  @column()
  declare streamKind: string | null

  /** `stream` rooms: the source script key, null for a pasted link. */
  @column()
  declare streamSource: string | null

  /** `stream` rooms: JSON the script needs to get a fresh link. Server only. */
  @column({ serializeAs: null })
  declare streamRef: string | null

  /** `stream` rooms: JSON headers the site needs (relayed rooms). Server only. */
  @column({ serializeAs: null })
  declare streamHeaders: string | null

  /** `stream` rooms: true = played through /ext/:slug instead of the link itself. */
  @column({ consume: (v) => Boolean(v) })
  declare streamRelay: boolean

  /**
   * Empty rooms: `stream` or `download`, chosen when the room is created.
   * `stream` is kept for the room's whole life: every video added later is
   * streamed (POST /api/rooms/:slug/source turns a link into a stream and
   * refuses files, magnets and YouTube).
   */
  @column()
  declare videoMode: 'stream' | 'download' | null

  /**
   * What a `stream` room's player opens: the site's link itself (direct
   * play, the default), or `/ext/<slug>` for a relayed room. Null otherwise.
   */
  @computed()
  get streamUrl(): string | null {
    if (this.roomType !== 'stream') return null
    return this.streamRelay ? `/ext/${encodeURIComponent(this.slug)}` : this.externalUrl
  }
}
