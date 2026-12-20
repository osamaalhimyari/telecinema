import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Per-CPU (ABI) split APKs for one app version, so a phone downloads only the
 * build for its own CPU. JSON:
 * `{ "arm64-v8a": { fileName, fileSize, versionCode }, "armeabi-v7a": {...} }`.
 * Null = only the main file (`file_name`) exists — the old single-APK behaviour.
 */
export default class extends BaseSchema {
  protected tableName = 'app_versions'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.text('abi_files').nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('abi_files')
    })
  }
}
