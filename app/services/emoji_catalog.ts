import { createHash } from 'node:crypto'
import Emoji from '#models/emoji'
import EmojiGroup from '#models/emoji_group'
import type { Pulse } from '#models/emoji_group'

/** One vibration type as the client sees it. */
export interface CatalogGroup {
  slug: string
  name: string
  pulses: Pulse[]
}

/** One catalogue entry as the client sees it. */
export interface CatalogEmoji {
  emoji: string
  category: string | null
  group: string | null
  enabled: boolean
  isDefault: boolean
}

/**
 * The whole payload `GET /api/emojis` returns. `revision` is a content hash —
 * the client stores it alongside its cached copy and sends it back, so an
 * unchanged catalogue costs one tiny 200 instead of re-sending ~90 rows.
 */
export interface EmojiCatalog {
  revision: string
  groups: CatalogGroup[]
  emojis: CatalogEmoji[]
}

/**
 * In-process cache of the built payload. The catalogue changes only when an
 * admin saves, so rebuilding it per app launch would be pure waste. Every write
 * path in `admin/emojis_controller` calls [invalidateEmojiCatalog].
 */
let cached: EmojiCatalog | null = null
let cachedAt = 0

/**
 * Ceiling on how long a memoized payload is trusted.
 *
 * [invalidateEmojiCatalog] only clears *this* process's copy, so if the app is
 * ever run with more than one worker, the process that did not handle the admin
 * save would otherwise serve the old catalogue forever. The TTL bounds that to a
 * minute without costing anything in the normal single-process case.
 */
const CACHE_TTL_MS = 60_000

/** Drops the memoized payload so the next read rebuilds it from the database. */
export function invalidateEmojiCatalog(): void {
  cached = null
  cachedAt = 0
}

/**
 * Builds (or returns the cached) catalogue.
 *
 * Emojis come back in `sortOrder` — the order the admin dragged them into — and
 * disabled ones are included with `enabled: false` so the client can keep their
 * vibration while leaving them out of the palette. Inactive groups are dropped
 * entirely, which makes every emoji pointing at them fall back to silent.
 */
export async function getEmojiCatalog(): Promise<EmojiCatalog> {
  if (cached && Date.now() - cachedAt < CACHE_TTL_MS) return cached

  const [groups, emojis] = await Promise.all([
    EmojiGroup.query().where('is_active', true).orderBy('sort_order', 'asc'),
    Emoji.query().orderBy('sort_order', 'asc').orderBy('id', 'asc'),
  ])

  const slugById = new Map<number, string>(groups.map((g) => [g.id, g.slug]))

  const payload: Omit<EmojiCatalog, 'revision'> = {
    groups: groups.map((g) => ({ slug: g.slug, name: g.name, pulses: g.pulses })),
    emojis: emojis.map((e) => ({
      emoji: e.emoji,
      category: e.category,
      // An emoji assigned to a now-inactive (or deleted) group reads as silent.
      group: e.groupId !== null ? (slugById.get(e.groupId) ?? null) : null,
      enabled: Boolean(e.isEnabled),
      isDefault: Boolean(e.isDefault),
    })),
  }

  const revision = createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
  cached = { revision, ...payload }
  cachedAt = Date.now()
  return cached
}
