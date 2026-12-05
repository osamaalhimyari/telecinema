import { BaseSchema } from '@adonisjs/lucid/schema'
import logger from '@adonisjs/core/services/logger'

/**
 * One-off data move: the old (pre-groups) rooms go into the group named
 * "Sigma Boy" (or "Sigma Boy Group"; trimmed, case-insensitive), like the old
 * favorites in migration 1799000000005.
 *
 * Old rooms = rows in the legacy group (`watch_groups.is_legacy = true`) or
 * with `group_id` NULL. Everything else stays where it is.
 *
 * Safety (this runs on the live database): exactly one matching, non-legacy
 * group, otherwise nothing is changed and the reason is logged. Restart the
 * site afterwards so rooms already open pick up their new group.
 */
const TARGET_NAMES = ['sigma boy', 'sigma boy group']

export default class extends BaseSchema {
  async up() {
    this.defer(async (db) => {
      const log = (msg: string) => logger.info(`[move-legacy-rooms] ${msg}`)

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

      const moved = await db
        .from('rooms')
        .where((q) => {
          q.whereNull('group_id')
          if (legacyIds.length) q.orWhereIn('group_id', legacyIds)
        })
        .update({ group_id: targetId })
      log(`group ${targetId}: moved ${Array.isArray(moved) ? moved[0] : moved} room(s)`)
    })
  }

  async down() {
    // No-op on purpose: we no longer know which rooms were legacy.
  }
}
