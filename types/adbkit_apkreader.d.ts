/**
 * Minimal ambient types for `@devicefarmer/adbkit-apkreader` (ships no types).
 * Only the bits `#services/apk_inspector` uses are declared.
 */
declare module '@devicefarmer/adbkit-apkreader' {
  interface ApkManifest {
    versionName?: string
    versionCode?: number
    package?: string
    [key: string]: unknown
  }

  /** The yauzl ZipFile the reader opens internally (`lazyEntries: true`). */
  interface ApkZipFile {
    readEntry(): void
    close(): void
    on(event: 'entry', listener: (entry: { fileName: string }) => void): this
    on(event: 'end', listener: () => void): this
    on(event: 'error', listener: (err: Error) => void): this
  }

  export default class ApkReader {
    static open(path: string): Promise<ApkReader>
    readManifest(): Promise<ApkManifest>
    /** Internal: opens the APK as a yauzl zip (used to list `lib/<abi>/`). */
    _open(): Promise<ApkZipFile>
  }
}
