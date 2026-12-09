import { BaseModel, column } from '@adonisjs/lucid/orm'

/** One saved chat text of a user (table `quick_messages`). */
export default class QuickMessage extends BaseModel {
  static table = 'quick_messages'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare text: string

  @column()
  declare position: number
}
