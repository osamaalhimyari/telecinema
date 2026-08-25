import Emoji from '#models/emoji'
import EmojiGroup, { formatPulses, parsePulses, PULSE_INTENSITIES } from '#models/emoji_group'
import type { PulseIntensity } from '#models/emoji_group'
import { getEmojiCatalog, invalidateEmojiCatalog } from '#services/emoji_catalog'
import { io } from '#start/socket'
import type { HttpContext } from '@adonisjs/core/http'

/** Longest emoji sequence we store (flags + ZWJ families run long). */
const MAX_EMOJI_LENGTH = 32

/**
 * Coerces an HTML form value to a boolean.
 *
 * Each checkbox in the grid is preceded by a hidden `0`, so an *unchecked* box
 * still posts. The body parser then hands back `['0', '1']` when it is checked —
 * so the last value is the truthful one.
 */
function toBool(value: unknown): boolean {
  const v = Array.isArray(value) ? value[value.length - 1] : value
  return v === true || v === 'true' || v === 'on' || v === '1' || v === 1
}

/** Trims a form value to a non-empty string, or null when blank. */
function cleanString(value: unknown, max = 60): string | null {
  const text = String(value ?? '').trim()
  return text.length ? text.slice(0, max) : null
}

/** Coerces an order field to a sane integer. */
function toOrder(value: unknown, fallback = 0): number {
  const n = Number(Array.isArray(value) ? value[0] : value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.round(n), 0), 100_000)
}

/** Resolves a submitted group id to an existing id, or null for "no vibration". */
function toGroupId(value: unknown, known: Set<number>): number | null {
  const n = Number(Array.isArray(value) ? value[0] : value)
  return Number.isFinite(n) && known.has(n) ? n : null
}

/** Builds a URL-safe, unique slug for a vibration type. */
function slugify(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'vibration'

  if (!taken.has(base)) return base
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base}-${Date.now()}`
}

/**
 * The emoji-catalogue dashboard: the reaction palette the app downloads at
 * launch, and the vibration types those emojis trigger.
 *
 * Every write goes through [publish], which drops the cached API payload and
 * nudges connected apps to re-fetch — mirroring how uploading a build pushes
 * `app_version_published`. All actions sit behind the `adminAuth` middleware.
 */
export default class EmojisController {
  /**
   * Invalidates the memoized `/api/emojis` payload and tells every connected app
   * the catalogue moved, so a running client picks up the change without waiting
   * for its next launch. The socket payload carries only the new revision — the
   * client re-fetches over REST, which keeps one code path for the catalogue.
   */
  private async publish() {
    invalidateEmojiCatalog()
    const { revision } = await getEmojiCatalog()
    io?.emit('emoji_catalog_updated', { revision })
  }

  // =========================================================================
  // The catalogue
  // =========================================================================

  /** The grid — every emoji, in palette order, with its section and vibration. */
  async index({ view }: HttpContext) {
    const [emojis, groups] = await Promise.all([
      Emoji.query().orderBy('sort_order', 'asc').orderBy('id', 'asc'),
      EmojiGroup.query().orderBy('sort_order', 'asc'),
    ])

    // Offer the sections already in use as datalist suggestions, so the admin
    // types a new one only when they actually want a new one.
    const categories = [...new Set(emojis.map((e) => e.category).filter(Boolean))] as string[]

    return view.render('admin/emojis/index', {
      emojis,
      groups,
      categories,
      enabledCount: emojis.filter((e) => e.isEnabled).length,
      defaultCount: emojis.filter((e) => e.isDefault).length,
    })
  }

  /** Adds a single emoji to the end of the catalogue. */
  async store({ request, response, session }: HttpContext) {
    const emoji = cleanString(request.input('emoji'), MAX_EMOJI_LENGTH)
    if (!emoji) {
      session.flash('error', 'Paste an emoji to add.')
      return response.redirect().back()
    }

    const existing = await Emoji.query().where('emoji', emoji).first()
    if (existing) {
      session.flash('error', `${emoji} is already in the catalogue.`)
      return response.redirect().back()
    }

    const groups = await EmojiGroup.query().select('id')
    const last = await Emoji.query().orderBy('sort_order', 'desc').first()

    await Emoji.create({
      emoji,
      label: cleanString(request.input('label')),
      category: cleanString(request.input('category')),
      groupId: toGroupId(request.input('group_id'), new Set(groups.map((g) => g.id))),
      isEnabled: toBool(request.input('is_enabled')),
      isDefault: toBool(request.input('is_default')),
      sortOrder: (last?.sortOrder ?? 0) + 10,
    })

    await this.publish()
    session.flash('success', `Added ${emoji} to the catalogue.`)
    return response.redirect('/admin/emojis')
  }

  /**
   * Saves the whole grid in one submit — section, vibration type, both flags and
   * the palette order for every row. Rows are posted as `rows[<id>][<field>]`;
   * anything not in the form (a row deleted in another tab) is skipped rather
   * than recreated.
   */
  async update({ request, response, session }: HttpContext) {
    const rows = request.input('rows')
    if (!rows || typeof rows !== 'object') {
      session.flash('error', 'Nothing to save.')
      return response.redirect().back()
    }

    const groups = await EmojiGroup.query().select('id')
    const knownGroups = new Set(groups.map((g) => g.id))

    const ids = Object.keys(rows)
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id))
    const emojis = await Emoji.query().whereIn('id', ids.length ? ids : [0])

    let changed = 0
    for (const emoji of emojis) {
      const row = (rows as Record<string, Record<string, unknown>>)[String(emoji.id)]
      if (!row) continue

      emoji.category = cleanString(row.category)
      emoji.groupId = toGroupId(row.group_id, knownGroups)
      emoji.isEnabled = toBool(row.is_enabled)
      emoji.isDefault = toBool(row.is_default)
      emoji.sortOrder = toOrder(row.sort_order, emoji.sortOrder)

      if (emoji.$isDirty) {
        await emoji.save()
        changed++
      }
    }

    await this.publish()
    session.flash(
      'success',
      changed ? `Saved ${changed} change${changed === 1 ? '' : 's'}.` : 'No changes to save.'
    )
    return response.redirect('/admin/emojis')
  }

  /** Removes one emoji from the catalogue entirely. */
  async destroy({ params, response, session }: HttpContext) {
    const emoji = await Emoji.findOrFail(params.id)
    const character = emoji.emoji
    await emoji.delete()

    await this.publish()
    session.flash('success', `Removed ${character} from the catalogue.`)
    return response.redirect('/admin/emojis')
  }

  // =========================================================================
  // Vibration types
  // =========================================================================

  /** The vibration-type manager, with a live preview for each pattern. */
  async groups({ view }: HttpContext) {
    const groups = await EmojiGroup.query().orderBy('sort_order', 'asc')
    const emojis = await Emoji.query().whereNotNull('group_id')

    // How many emojis each type drives — the number that makes "delete" a real
    // decision rather than a guess.
    const usage = new Map<number, string[]>()
    for (const e of emojis) {
      if (e.groupId === null) continue
      const list = usage.get(e.groupId) ?? []
      list.push(e.emoji)
      usage.set(e.groupId, list)
    }

    return view.render('admin/emojis/groups', {
      groups: groups.map((g) => ({
        model: g,
        pattern: formatPulses(g.pulses),
        // Millisecond offsets alone — enough for the browser's vibrate() preview.
        offsets: g.pulses.map((p) => p.at),
        users: usage.get(g.id) ?? [],
      })),
      intensities: PULSE_INTENSITIES,
    })
  }

  /** Creates a new vibration type. */
  async storeGroup({ request, response, session }: HttpContext) {
    const name = cleanString(request.input('name'))
    if (!name) {
      session.flash('error', 'Give the vibration type a name.')
      return response.redirect().back()
    }

    const pulses = parsePulses(
      request.input('pattern'),
      cleanString(request.input('intensity')) as PulseIntensity
    )
    if (pulses.length === 0) {
      session.flash('error', 'Enter at least one pulse, e.g. "0, 110, 220".')
      return response.redirect().back()
    }

    const existing = await EmojiGroup.query().select('slug', 'sort_order')
    const last = existing.reduce((max, g) => Math.max(max, g.sortOrder), 0)

    await EmojiGroup.create({
      name,
      slug: slugify(name, new Set(existing.map((g) => g.slug))),
      pulses,
      isActive: true,
      sortOrder: last + 1,
    })

    await this.publish()
    session.flash('success', `Created the "${name}" vibration.`)
    return response.redirect('/admin/emojis/vibrations')
  }

  /** Renames a type and/or rewrites its pulse pattern. */
  async updateGroup({ params, request, response, session }: HttpContext) {
    const group = await EmojiGroup.findOrFail(params.id)

    const name = cleanString(request.input('name'))
    if (name) group.name = name

    const pulses = parsePulses(
      request.input('pattern'),
      cleanString(request.input('intensity')) as PulseIntensity
    )
    if (pulses.length === 0) {
      session.flash('error', `"${group.name}" needs at least one pulse — nothing was changed.`)
      return response.redirect().back()
    }
    group.pulses = pulses
    group.sortOrder = toOrder(request.input('sort_order'), group.sortOrder)
    await group.save()

    await this.publish()
    session.flash('success', `Updated the "${group.name}" vibration.`)
    return response.redirect('/admin/emojis/vibrations')
  }

  /** Mutes / unmutes a type without unassigning any of its emojis. */
  async toggleGroup({ params, response, session }: HttpContext) {
    const group = await EmojiGroup.findOrFail(params.id)
    group.isActive = !group.isActive
    await group.save()

    await this.publish()
    session.flash(
      'success',
      group.isActive ? `"${group.name}" vibrates again.` : `Muted "${group.name}".`
    )
    return response.redirect('/admin/emojis/vibrations')
  }

  /**
   * Deletes a type. The `emojis.group_id` foreign key is `ON DELETE SET NULL`,
   * so its emojis stay in the catalogue and simply stop vibrating.
   */
  async destroyGroup({ params, response, session }: HttpContext) {
    const group = await EmojiGroup.findOrFail(params.id)
    const name = group.name
    const silenced = await Emoji.query().where('group_id', group.id).count('* as total')
    const count = Number(silenced[0]?.$extras?.total ?? 0)

    await group.delete()

    await this.publish()
    session.flash(
      'success',
      count
        ? `Deleted "${name}" — ${count} emoji${count === 1 ? '' : 's'} no longer vibrate.`
        : `Deleted "${name}".`
    )
    return response.redirect('/admin/emojis/vibrations')
  }
}
