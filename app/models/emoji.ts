import { BaseModel, belongsTo, column } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import { DateTime } from 'luxon'
import EmojiGroup from '#models/emoji_group'

/**
 * One entry in the reaction catalogue the Flutter client downloads at launch.
 *
 * Replaces the hard-coded `kReactionEmojis` list. Each row carries where the
 * emoji shows up (`isEnabled`, `category`, `sortOrder`), whether a new room
 * starts with it checked (`isDefault`), and which vibration type it triggers
 * (`groupId`, null for silent).
 *
 * Disabled rows are still sent to the client: they are hidden from the palette
 * but keep their vibration, so an emoji picked from the phone's own keyboard
 * still buzzes the way it always did.
 *
 * Declared against `BaseModel` directly — see the note on [EmojiGroup].
 */
export default class Emoji extends BaseModel {
  static table = 'emojis'

  @column({ isPrimary: true })
  declare id: number

  /** The character(s), e.g. "❤️" — may be a multi-codepoint sequence. */
  @column()
  declare emoji: string

  /** Optional admin-facing name; purely for finding a row in a long list. */
  @column()
  declare label: string | null

  /** Section heading in the app's picker ("Hearts"). Null groups under "Other". */
  @column()
  declare category: string | null

  /** The vibration type, or null for an emoji that does not buzz. */
  @column()
  declare groupId: number | null

  /** Hidden from the palette when false (its vibration still applies). */
  @column()
  declare isEnabled: boolean

  /** Pre-checked in the create-room palette. */
  @column()
  declare isDefault: boolean

  @column()
  declare sortOrder: number

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => EmojiGroup, { foreignKey: 'groupId' })
  declare group: BelongsTo<typeof EmojiGroup>
}
