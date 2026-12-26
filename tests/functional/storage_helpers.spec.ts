import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import StorageHelper from '#models/storage_helper'
import { encryptHelperKey, refreshHelper, signedViewUrl } from '#services/storage_helpers'

/*
|--------------------------------------------------------------------------
| Storage helper traffic, as Admin → Storage servers shows it
|--------------------------------------------------------------------------
|
| Runs the real helper (`helpers/storage/server.mjs`) on this machine with
| its own folder under tmp/test-fixtures, lets a "viewer" load a file from it
| and reads the numbers the admin page shows.
*/

const PORT = 3398
const KEY = 'zztest-storage-helper-key-0123456789abcdef'
const DIR = app.makePath('tmp/test-fixtures/storage-helper')
const FILE = 'aaaaaaaaaaaaaaaaaaaaaaaa.mp4'
const FILE_BYTES = 300 * 1024

let helper: ChildProcess | null = null

async function startHelper(): Promise<void> {
  await rm(DIR, { recursive: true, force: true })
  await mkdir(DIR, { recursive: true })
  await writeFile(`${DIR}/${FILE}`, Buffer.alloc(FILE_BYTES, 1))
  helper = spawn(process.execPath, [app.makePath('helpers/storage/server.mjs')], {
    env: { ...process.env, PORT: String(PORT), HELPER_KEY: KEY, MAX_BYTES: String(50 * 1024 * 1024), FILES_DIR: DIR },
    stdio: 'ignore',
  })
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/`)
      return
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error('the storage helper did not start')
}

test.group('Storage helper traffic', (group) => {
  group.setup(startHelper)
  group.teardown(async () => {
    helper?.kill()
    await rm(DIR, { recursive: true, force: true })
  })

  test('the helper reports its speed now, and the admin page shows it with the traffic', async ({ assert }) => {
    const row = await StorageHelper.create({
      name: 'zztest storage',
      url: `http://127.0.0.1:${PORT}`,
      secret: encryptHelperKey(KEY),
      enabled: true,
    })

    // Nothing sent yet.
    const before = await refreshHelper(row)
    assert.equal(before?.version, '1.3.0')
    assert.equal(row.bytesPerSec, 0)
    assert.equal(row.runningCount, 0)
    assert.equal(row.servedTotalBytes, 0)

    // A viewer loads the file.
    const res = await fetch(signedViewUrl(row, FILE))
    assert.equal(res.status, 200)
    assert.equal((await res.arrayBuffer()).byteLength, FILE_BYTES)

    await refreshHelper(row)
    assert.equal(row.servedTotalBytes, FILE_BYTES)
    assert.equal(row.servedMonthBytes, FILE_BYTES)
    // 300 KB in the last 10 seconds.
    assert.equal(row.bytesPerSec, FILE_BYTES / 10)

    const { default: StorageHelpersController } = await import('#controllers/admin/storage_helpers_controller')
    const { default: edge } = await import('edge.js')
    const html = (await new StorageHelpersController().index({
      request: { input: () => undefined },
      view: edge.createRenderer().share({
        csrfField: () => '',
        flashMessages: { has: () => false, get: () => '' },
      }),
    } as any)) as string

    assert.include(html, '<th>Now</th>')
    assert.include(html, '30 KB/s to viewers')
    assert.include(html, '0 download(s) running')
    // Small traffic is written in KB, like on the media servers page (it was "0 MB").
    assert.include(html, '300 KB to viewers')
    assert.notInclude(html, '0 MB to viewers')

    // A helper before v1.3.0 does not say how fast it sends.
    row.bytesPerSec = null
    row.enabled = false
    await row.save()
    const old = (await new StorageHelpersController().index({
      request: { input: () => undefined },
      view: edge.createRenderer().share({
        csrfField: () => '',
        flashMessages: { has: () => false, get: () => '' },
      }),
    } as any)) as string
    assert.include(old, 'update the helper')

    await row.delete()
  })
})
