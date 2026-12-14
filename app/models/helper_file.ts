import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * A room video file kept on a storage helper instead of `storage/videos`.
 * Rooms and episodes still point at it by `video_filename`; this row says where
 * the bytes are.
 */
export default class HelperFile extends BaseModel {
  static table = 'helper_files'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare filename: string

  @column()
  declare helperId: number

  @column({ consume: (v) => Number(v ?? 0) })
  declare size: number

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime | null
}
