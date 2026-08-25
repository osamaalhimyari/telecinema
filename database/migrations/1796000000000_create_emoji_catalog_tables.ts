import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Creates the server-driven emoji catalogue: `emoji_groups` (vibration
 * patterns) and `emojis` (the catalogue itself).
 *
 * Until now both lived hard-coded in the Flutter client — the 90-emoji palette
 * in `core/constants/reaction_emojis.dart` and the three haptic patterns in
 * `watch_cubit.dart`. Moving them here lets the admin panel change the palette,
 * the section labels, the per-room defaults and the vibration timings without
 * shipping a new APK.
 *
 * An `emoji_groups` row is one *type of vibration*. `pulses` is a JSON array of
 * `{ at, intensity }` — `at` is the millisecond offset from the start of the
 * reaction and `intensity` maps onto Flutter's `HapticFeedback` methods
 * (light / medium / heavy / selection / vibrate). So the current "laugh" buzz is
 * `[{at:0},{at:110},{at:220}]`. An emoji with no group simply does not vibrate.
 *
 * Both tables are seeded below with exactly what the app hard-codes today, so
 * running this migration changes no behaviour — it only makes it editable.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('emoji_groups', (table) => {
      table.increments('id').notNullable()
      table.string('name').notNullable() // human label shown in the admin panel
      table.string('slug', 64).notNullable().unique() // stable key sent to the client
      table.text('pulses').notNullable() // JSON: [{ at: ms, intensity: '...' }, ...]
      table.boolean('is_active').notNullable().defaultTo(true)
      table.integer('sort_order').notNullable().defaultTo(0)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.createTable('emojis', (table) => {
      table.increments('id').notNullable()
      table.string('emoji', 32).notNullable() // the character(s) themselves
      table.string('label').nullable() // optional name, admin-facing only
      table.string('category').nullable() // section heading in the app's picker
      table
        .integer('group_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('emoji_groups')
        .onDelete('SET NULL') // deleting a vibration type just silences its emojis
      table.boolean('is_enabled').notNullable().defaultTo(true)
      table.boolean('is_default').notNullable().defaultTo(false) // pre-checked on create-room
      table.integer('sort_order').notNullable().defaultTo(0)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.index(['sort_order'])
      table.index(['group_id'])
    })

    this.defer(async (db) => {
      // MySQL's older default charset (utf8mb3) cannot store 4-byte emoji, and
      // MonsterASP's server may still default to it. Force utf8mb4 before the
      // seed writes any characters. Wrapped because SQLite has no such concept.
      if (db.dialect.name === 'mysql') {
        try {
          await db.rawQuery(
            'ALTER TABLE emojis CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_bin'
          )
        } catch {
          // Server is already utf8mb4, or the account lacks ALTER. Either way the
          // seed below surfaces a real problem far more clearly than a hard fail.
        }
      }

      // A plain `new Date()` is written by better-sqlite3 as a unix number, which
      // Lucid's `@column.dateTime` then refuses to read back ("number cannot be
      // formatted"). A `YYYY-MM-DD HH:mm:ss` string is understood by both SQLite
      // and MySQL, so the seed reads back correctly on either connection.
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ')

      // ---- Vibration types: the three patterns watch_cubit.dart hard-codes ---
      const groups = [
        { slug: 'laugh', name: 'Laugh', at: [0, 110, 220], order: 1 },
        { slug: 'heart', name: 'Heartbeat', at: [0, 150, 600, 750], order: 2 },
        { slug: 'scared', name: 'Shiver', at: [0, 60, 120, 180, 240], order: 3 },
      ]
      await db.table('emoji_groups').multiInsert(
        groups.map((g) => ({
          name: g.name,
          slug: g.slug,
          pulses: JSON.stringify(g.at.map((at) => ({ at, intensity: 'vibrate' }))),
          is_active: true,
          sort_order: g.order,
          created_at: now,
          updated_at: now,
        }))
      )

      const groupIds = new Map<string, number>()
      for (const row of await db.from('emoji_groups').select('id', 'slug')) {
        groupIds.set(String(row.slug), Number(row.id))
      }

      // ---- The catalogue: reaction_emojis.dart, in its original order --------
      // Tuple: [emoji, vibration group, pre-selected on create-room?, hidden?].
      // "Pre-selected" reproduces `defaultReactions` in create_room_form_cubit.
      // "Hidden" keeps an emoji's vibration working while leaving it out of the
      // palette — those three were only ever reachable from the phone keyboard.
      type Seed = [string, string | null, boolean?, boolean?]
      const seeds: Seed[] = [
        // -- Smileys ------------------------------------------------------
        ['\u{1F602}', 'laugh', true],
        ['\u{1F923}', 'laugh'],
        ['\u{1F605}', null],
        ['\u{1F60A}', null],
        ['\u{1F60D}', 'heart'],
        ['\u{1F970}', 'heart'],
        ['\u{1F618}', 'heart'],
        ['\u{1F60E}', null],
        ['\u{1F929}', null],
        ['\u{1F973}', null],
        ['\u{1F61C}', null],
        ['\u{1F92A}', null],
        ['\u{1F607}', null],
        ['\u{1F642}', null],
        ['\u{1F609}', null],
        ['\u{1F60C}', null],
        ['\u{1F60F}', null],
        ['\u{1F914}', null],
        ['\u{1F928}', null],
        ['\u{1F610}', null],
        ['\u{1F611}', null, true],
        ['\u{1F634}', null],
        ['\u{1F60B}', null],
        ['\u{1F917}', null],
        ['\u{1F92D}', null],
        // -- Reactions (negative / shock) ---------------------------------
        ['\u{1F97A}', null],
        ['\u{1F622}', null, true],
        ['\u{1F62D}', null],
        ['\u{1F624}', null],
        ['\u{1F620}', null],
        ['\u{1F621}', null],
        ['\u{1F92C}', null],
        ['\u{1F631}', 'scared'],
        ['\u{1F628}', 'scared'],
        ['\u{1F630}', 'scared'],
        ['\u{1F62E}', 'scared', true],
        ['\u{1F626}', 'scared', false, true],
        ['\u{1F627}', 'scared', false, true],
        ['\u{1F62F}', 'scared', false, true],
        ['\u{1F613}', null],
        ['\u{1F92F}', null],
        ['\u{1F633}', null],
        ['\u{1F976}', null],
        ['\u{1F975}', null],
        ['\u{1F922}', null],
        ['\u{1F92E}', null],
        ['\u{1F927}', null],
        ['\u{1F637}', null],
        ['\u{1F912}', null],
        ['\u{1F480}', null],
        ['\u{1F47B}', null],
        ['\u{1F921}', null],
        ['\u{1F47D}', null],
        // -- Gestures ------------------------------------------------------
        ['\u{1F44D}', null, true],
        ['\u{1F44E}', null, true],
        ['\u{1F44F}', null],
        ['\u{1F64C}', null],
        ['\u{1F64F}', null],
        ['\u{1F4AA}', null],
        ['\u{1F440}', null],
        ['\u{1F525}', null, true],
        ['✨', null],
        ['\u{1F4AF}', null],
        ['⚡', null],
        ['\u{1F4A5}', null],
        // -- Hearts --------------------------------------------------------
        ['❤️', 'heart', true],
        ['\u{1F9E1}', 'heart'],
        ['\u{1F49B}', 'heart'],
        ['\u{1F49A}', 'heart'],
        ['\u{1F499}', 'heart'],
        ['\u{1F49C}', 'heart'],
        ['\u{1F5A4}', 'heart'],
        ['\u{1F494}', 'heart'],
        ['\u{1F496}', 'heart'],
        ['\u{1F495}', 'heart'],
        ['\u{1F498}', 'heart'],
        ['\u{1F49D}', 'heart'],
        // -- Fun -----------------------------------------------------------
        ['\u{1F389}', null],
        ['\u{1F38A}', null],
        ['\u{1F388}', null],
        ['\u{1F31F}', null],
        ['⭐', null],
        ['\u{1F37F}', null],
        ['\u{1F346}', 'heart'],
        ['\u{1F3B5}', null],
        ['❓', null],
        ['❗', null],
        ['\u{1F4A9}', null],
        ['\u{1F91D}', null],
      ]

      /** Section headings, matching the blocks the constant file was grouped in. */
      const categoryFor = (index: number): string => {
        if (index < 25) return 'Smileys'
        if (index < 53) return 'Reactions'
        if (index < 65) return 'Gestures'
        if (index < 77) return 'Hearts'
        return 'Fun'
      }

      await db.table('emojis').multiInsert(
        seeds.map(([emoji, group, isDefault, hidden], i) => ({
          emoji,
          label: null,
          category: categoryFor(i),
          group_id: group ? (groupIds.get(group) ?? null) : null,
          is_enabled: !hidden,
          is_default: Boolean(isDefault),
          sort_order: (i + 1) * 10,
          created_at: now,
          updated_at: now,
        }))
      )
    })
  }

  async down() {
    this.schema.dropTable('emojis')
    this.schema.dropTable('emoji_groups')
  }
}
