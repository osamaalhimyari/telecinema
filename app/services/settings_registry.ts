/**
 * Every setting the admin Settings page can edit, in one place. The page is
 * rendered from this list, so adding a setting = adding one entry here (no
 * migration: values live as rows in `app_settings`).
 *
 * Resolution order for a value (see `#services/app_settings`):
 *   1. the row saved from the admin panel
 *   2. the `env` variable named here, when set (keeps today's .env working)
 *   3. `default`
 *
 * Only settings the code actually reads are listed. Values that must exist
 * before the database is reachable (APP_KEY, DB_*, HOST, PORT, APP_URL…) stay
 * in .env.
 */

export type SettingType = 'text' | 'secret' | 'bool' | 'number' | 'list' | 'file'

export interface SettingField {
  key: string
  label: string
  type: SettingType
  default: string | number | boolean | string[]
  env?: string
  help?: string
  /** For `number`: inclusive bounds enforced on save. */
  min?: number
  max?: number
}

export interface SettingSection {
  key: string
  title: string
  description: string
  /** Key of a `bool` field shown as the card's Enabled / Disabled chip. */
  toggle?: string
  fields: SettingField[]
}

export const SETTINGS_REGISTRY: SettingSection[] = [
  {
    key: 'source_health',
    title: 'Source health check',
    description:
      'Every few hours each switched-on source is asked to find one well-known title. The result shows on the Sources page; a source that worked before and fails now sends one notification.',
    toggle: 'enabled',
    fields: [
      { key: 'enabled', label: 'Enabled', type: 'bool', default: true },
      { key: 'every_hours', label: 'Check every (hours)', type: 'number', default: 12, min: 1, max: 168 },
      { key: 'movie_title', label: 'Test movie: title', type: 'text', default: 'Inception' },
      { key: 'movie_year', label: 'Test movie: year', type: 'text', default: '2010' },
      { key: 'movie_imdb', label: 'Test movie: IMDb id', type: 'text', default: 'tt1375666' },
      { key: 'series_title', label: 'Test series: title', type: 'text', default: 'Breaking Bad', help: 'Used for sources that only have series (season 1, episode 1).' },
      { key: 'series_imdb', label: 'Test series: IMDb id', type: 'text', default: 'tt0903747' },
      {
        key: 'alert_emails',
        label: 'Notify these accounts',
        type: 'list',
        default: [],
        help: 'One account email per line. Their phones get the notification when a source breaks. Empty = no notification, the Sources page still shows it.',
      },
    ],
  },
  {
    key: 'moby',
    title: 'Moby (Gemini API)',
    description:
      'The room assistant on the website and in the app, through the official Gemini API: text, the picture on screen and voice messages. Without a key the website has no Moby and the app keeps using its own Firebase setup.',
    toggle: 'enabled',
    fields: [
      { key: 'enabled', label: 'Enabled', type: 'bool', default: true },
      {
        key: 'api_key',
        label: 'Gemini API key',
        type: 'secret',
        default: '',
        env: 'GEMINI_API_KEY',
        help: 'Create one at aistudio.google.com/apikey and paste it here. It stays on the server and is never sent to the website or the app.',
      },
      {
        key: 'model',
        label: 'Model',
        type: 'text',
        default: 'gemini-3.8-flash',
        help: 'A model that takes text, images and audio on generateContent.',
      },
      {
        key: 'daily_limit',
        label: 'Questions per user a day',
        type: 'number',
        default: 60,
        min: 1,
        max: 1000,
        help: 'All users share the key\'s free quota; this keeps one user from using it up.',
      },
    ],
  },
  {
    key: 'google',
    title: 'Google sign-in',
    description: 'OAuth client IDs whose ID tokens the server accepts.',
    fields: [
      {
        key: 'client_ids',
        label: 'Allowed client IDs',
        type: 'list',
        default: [],
        env: 'GOOGLE_CLIENT_IDS',
        help: 'One per line: the Web client ID (Android tokens carry it), the iOS client ID, and any desktop client ID. A token whose audience is not in this list is refused.',
      },
      {
        key: 'web_client_id',
        label: 'Website client ID',
        type: 'text',
        default: '',
        env: 'GOOGLE_WEB_CLIENT_ID',
        help: 'Used by the "Sign in with Google" button on the website. Usually the same Web client ID as above.',
      },
    ],
  },
  {
    key: 'security',
    title: 'Access',
    description: 'Who may use the API and for how long a sign-in lasts.',
    toggle: 'enforce_auth',
    fields: [
      {
        key: 'enforce_auth',
        label: 'Require sign-in',
        type: 'bool',
        default: true,
        env: 'AUTH_ENFORCED',
        help: 'On: every app request needs a signed-in user and only group members see a group. Off: requests without a token behave as before accounts existed (all rooms visible). Keep it off only for the short window while old app builds update.',
      },
      {
        key: 'token_days',
        label: 'Sign-in lifetime (days)',
        type: 'number',
        default: 90,
        min: 1,
        max: 3650,
      },
    ],
  },
  {
    key: 'youtube',
    title: 'YouTube',
    description: 'YouTube rooms (stream) and YouTube downloads, through yt-dlp.',
    toggle: 'enabled',
    fields: [
      { key: 'enabled', label: 'Enabled', type: 'bool', default: true },
      {
        key: 'cookies',
        label: 'Cookies file (cookies.txt)',
        type: 'file',
        default: '',
        help: 'Netscape cookies.txt exported from a signed-in YouTube browser session. Passed to yt-dlp as --cookies. Stored under storage/settings, never public.',
      },
      {
        key: 'proxy',
        label: 'Proxy URL',
        type: 'secret',
        default: '',
        help: 'e.g. http://user:pass@host:port — passed to yt-dlp as --proxy.',
      },
      {
        key: 'max_height',
        label: 'Default max height',
        type: 'number',
        default: 1080,
        min: 144,
        max: 4320,
      },
      {
        key: 'max_filesize',
        label: 'Max download size',
        type: 'text',
        default: '15G',
        help: 'yt-dlp --max-filesize value, e.g. 15G or 800M.',
      },
      { key: 'ytdlp_path', label: 'yt-dlp path', type: 'text', default: '', env: 'YT_DLP_PATH', help: 'Empty = bundled binary.' },
      { key: 'ffmpeg_path', label: 'ffmpeg path', type: 'text', default: '', env: 'FFMPEG_PATH', help: 'Empty = bundled binary.' },
    ],
  },
  {
    key: 'stream',
    title: 'Stream rooms',
    description: 'Rooms that play a direct link (mp4 / m3u8) from another site. Each viewer loads the video from that site; nothing is downloaded to the server.',
    toggle: 'enabled',
    fields: [{ key: 'enabled', label: 'Enabled', type: 'bool', default: true }],
  },
  {
    key: 'telegram',
    title: 'Telegram',
    description: 'Rooms from public Telegram channel posts (t.me links). Public posts only, no account.',
    toggle: 'enabled',
    fields: [{ key: 'enabled', label: 'Enabled', type: 'bool', default: true }],
  },
  {
    key: 'uploads',
    title: 'Uploads & downloads',
    description: 'Size and type limits for room videos, subtitles and voice clips.',
    fields: [
      {
        key: 'max_video_gb',
        label: 'Max video size (GB)',
        type: 'number',
        default: 15,
        min: 1,
        max: 200,
        help: 'Applies to uploads, link downloads and magnet downloads.',
      },
      {
        key: 'video_extensions',
        label: 'Allowed video extensions',
        type: 'list',
        default: ['mp4', 'm4v', 'webm', 'ogv', 'ogg', 'mov'],
        help: 'For uploads and link downloads. Torrents additionally accept mkv and avi.',
      },
      {
        key: 'keep_videos',
        label: 'Videos kept in a room',
        type: 'number',
        default: 5,
        min: 0,
        max: 500,
        help: 'When a video is added and the room then has more than this many, the oldest ones before the video now playing are deleted, with a note from Moby in the chat. 0 keeps everything.',
      },
      { key: 'max_subtitle_mb', label: 'Max subtitle size (MB)', type: 'number', default: 2, min: 1, max: 50 },
      { key: 'max_voice_mb', label: 'Max voice clip size (MB)', type: 'number', default: 10, min: 1, max: 100 },
      {
        key: 'disk_gb',
        label: 'Disk size of this server (GB)',
        type: 'number',
        default: 5,
        min: 0,
        max: 100000,
        help: "Your hosting plan's disk (5 GB by default), shown in Admin → Storage servers. 0 = use what the host reports (on shared hosting that is the whole shared disk, not your plan).",
      },
    ],
  },
  {
    key: 'subtitles',
    title: 'Subtitles',
    description: 'OpenSubtitles search used by "Download subtitle" in rooms.',
    fields: [
      { key: 'opensubtitles_base', label: 'OpenSubtitles API URL', type: 'text', default: 'https://rest.opensubtitles.org' },
      { key: 'user_agent', label: 'User agent', type: 'text', default: 'TemporaryUserAgent' },
    ],
  },
  {
    key: 'browser',
    title: 'In-app browser',
    description: 'The app Browser screen that loads sites through this server.',
    fields: [
      {
        key: 'proxy_key',
        label: 'Access key',
        type: 'secret',
        default: '',
        env: 'BROWSE_PROXY_KEY',
        help: 'Empty = feature off. Must equal Endpoints.browseKey in the app build.',
      },
      {
        key: 'ad_block',
        label: 'Block ads',
        type: 'bool',
        default: true,
        help: 'Requests to ad, tracker and popup hosts are dropped. The list is resources/adblock/hosts.txt.',
      },
      {
        key: 'ad_hosts',
        label: 'Extra hosts to block',
        type: 'list',
        default: [],
        help: 'One host per line, e.g. ads.example.com. A host also covers its subdomains.',
      },
    ],
  },
  {
    key: 'chat',
    title: 'Room chat',
    description: 'Anti-spam limits for chat messages.',
    fields: [
      { key: 'rate_max', label: 'Messages per window', type: 'number', default: 6, min: 1, max: 100 },
      { key: 'rate_window_sec', label: 'Window (seconds)', type: 'number', default: 6, min: 1, max: 600 },
      { key: 'max_length', label: 'Max message length', type: 'number', default: 500, min: 10, max: 5000 },
    ],
  },
  {
    key: 'camera',
    title: 'Room cameras',
    description: 'Members can open their camera in a room (app and website). The video goes through this server, about 0.2 Mbit/s per camera, only to viewers who show it.',
    toggle: 'enabled',
    fields: [
      { key: 'enabled', label: 'Enabled', type: 'bool', default: true },
      { key: 'max_cameras', label: 'Most cameras at once in a room', type: 'number', default: 4, min: 1, max: 8 },
    ],
  },
  {
    key: 'assistant',
    title: 'Moby on the phone',
    description:
      'Moby (the app\'s assistant) can answer with the AI model built into some newer phones (Gemini Nano, through Google ML Kit) instead of the online Gemini quota. The phone checks by itself whether it can; other phones keep using the online model. Nothing runs on this server. Phones read this switch when the app starts.',
    toggle: 'on_device',
    fields: [{ key: 'on_device', label: 'Use the phone\'s own AI model when it has one', type: 'bool', default: false }],
  },
  {
    key: 'notifications',
    title: 'Notifications',
    description: 'Push notifications (Firebase Cloud Messaging): a new room in a group, and invites to watch.',
    toggle: 'enabled',
    fields: [
      { key: 'enabled', label: 'Enabled', type: 'bool', default: true },
      {
        key: 'reminder_minutes',
        label: 'Reminder before a scheduled room (minutes)',
        type: 'number',
        default: 10,
        min: 1,
        max: 120,
      },
      {
        key: 'service_account',
        label: 'Firebase service-account key (JSON)',
        type: 'secret',
        default: '',
        env: 'FIREBASE_SERVICE_ACCOUNT',
        help: 'Firebase console → Project settings → Service accounts → Generate new private key. Paste the whole JSON. Nothing is sent without it.',
      },
      {
        key: 'web_api_key',
        label: 'Web app: apiKey',
        type: 'text',
        default: '',
        help: 'Website only. Firebase console → Project settings → Your apps → Web app.',
      },
      { key: 'web_app_id', label: 'Web app: appId', type: 'text', default: '' },
      { key: 'web_sender_id', label: 'Web app: messagingSenderId', type: 'text', default: '' },
      {
        key: 'web_vapid_key',
        label: 'Web push certificate (VAPID key)',
        type: 'text',
        default: '',
        help: 'Firebase console → Project settings → Cloud Messaging → Web Push certificates.',
      },
    ],
  },
  {
    key: 'devices',
    title: 'Devices',
    description:
      'Approve or block the phones and browsers that use the app and the website. A real MAC address is not available to apps or browsers, so each device is known by its own id. A pending or blocked device can do nothing; the admin panel always stays open. See Admin → Devices for the list.',
    toggle: 'enabled',
    fields: [
      { key: 'enabled', label: 'Enabled', type: 'bool', default: false },
      {
        key: 'pending_default',
        label: 'New devices wait for approval',
        type: 'bool',
        default: false,
        help: 'Off: every device is allowed unless you block it. On: a device with no decision can do nothing until you approve it (app versions from before this feature need an approved device on the same account to enter rooms).',
      },
    ],
  },
  {
    key: 'backup',
    title: 'Database backup',
    description:
      'Copies every table of this site\'s database into a second MySQL database, on the period you choose. Use an empty database kept only for this: its tables are replaced on every run. See Admin → Database backup for the runs.',
    toggle: 'enabled',
    fields: [
      { key: 'enabled', label: 'Enabled', type: 'bool', default: false },
      {
        key: 'every_hours',
        label: 'Run every (hours)',
        type: 'number',
        default: 24,
        min: 1,
        max: 720,
        help: '24 = once a day, 168 = once a week.',
      },
      { key: 'host', label: 'Backup database: host', type: 'text', default: '' },
      { key: 'port', label: 'Backup database: port', type: 'number', default: 3306, min: 1, max: 65535 },
      { key: 'user', label: 'Backup database: user', type: 'text', default: '' },
      { key: 'password', label: 'Backup database: password', type: 'secret', default: '' },
      { key: 'database', label: 'Backup database: name', type: 'text', default: '' },
    ],
  },
  {
    key: 'app',
    title: 'Android app',
    description: 'Checks applied when publishing app builds.',
    fields: [
      {
        key: 'android_package',
        label: 'Android package name',
        type: 'text',
        default: '',
        env: 'APP_ANDROID_PACKAGE',
        help: 'Uploaded APKs must match it. Empty = no check.',
      },
    ],
  },
]

export function findField(section: string, key: string): SettingField | undefined {
  return SETTINGS_REGISTRY.find((s) => s.key === section)?.fields.find((f) => f.key === key)
}
