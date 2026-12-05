import { BaseSchema } from '@adonisjs/lucid/schema'
import logger from '@adonisjs/core/services/logger'

/**
 * One-off data move: the old (pre-groups) favorites go into the group named
 * "Sigma Boy" (or "Sigma Boy Group"; trimmed, case-insensitive).
 *
 * Old favorites = rows in the legacy group (`watch_groups.is_legacy = true`)
 * or with `group_id` NULL. Everything else stays where it is.
 *
 * Safety rules (this runs on the live database):
 *  - exactly one matching, non-legacy group, otherwise nothing is changed and
 *    the reason is logged (never guess);
 *  - the unique key `(group_id, media_id)` is respected: when the target
 *    already has that media_id (or an earlier moved row brought it), the old
 *    duplicate row is deleted instead of moved;
 *  - `user_id` is not touched.
 */
const TARGET_NAMES = ['sigma boy', 'sigma boy group']

export default class extends BaseSchema {
  async up() {
    this.defer(async (db) => {
      const log = (msg: string) => logger.info(`[move-legacy-favorites] ${msg}`)

      const groups = await db.from('watch_groups').select('id', 'name', 'is_legacy')
      const matches = groups.filter(
        (g) =>
          !Boolean(Number(g.is_legacy)) &&
          TARGET_NAMES.includes(String(g.name ?? '').trim().toLowerCase())
      )
      if (matches.length !== 1) {
        log(
          matches.length === 0
            ? 'no group named "Sigma Boy" found; nothing moved'
            : `${matches.length} groups match "Sigma Boy" (ids ${matches.map((g) => g.id).join(', ')}); nothing moved`
        )
        return
      }
      const targetId = Number(matches[0].id)

      const legacyIds = groups.filter((g) => Boolean(Number(g.is_legacy))).map((g) => Number(g.id))
      const sources = await db
        .from('favorites')
        .where((q) => {
          q.whereNull('group_id')
          if (legacyIds.length) q.orWhereIn('group_id', legacyIds)
        })
        .select('id', 'media_id')
        .orderBy('id', 'asc')
      if (sources.length === 0) {
        log(`no old favorites to move into group ${targetId}`)
        return
      }

      const existing = await db.from('favorites').where('group_id', targetId).select('media_id')
      const taken = new Set(existing.map((r) => String(r.media_id)))

      let moved = 0
      let dropped = 0
      for (const row of sources) {
        const mediaId = String(row.media_id)
        if (taken.has(mediaId)) {
          await db.from('favorites').where('id', row.id).delete()
          dropped++
        } else {
          await db.from('favorites').where('id', row.id).update({ group_id: targetId })
          taken.add(mediaId)
          moved++
        }
      }
      log(`group ${targetId}: moved ${moved}, removed ${dropped} duplicate(s)`)
    })
  }

  async down() {
    // No-op on purpose: the data move cannot be reversed (we no longer know
    // which rows were legacy, and duplicates were deleted).
  }
}
