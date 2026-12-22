import { test } from '@japa/runner'
import AppVersion, { compareVersions } from '#models/app_version'

function version(fields: Partial<AppVersion>): AppVersion {
  const v = new AppVersion()
  v.merge({ versionName: '1.0.5', versionCode: 5, fileName: 'app.apk', fileSize: 100, status: 'published', ...fields })
  return v
}

const SPLITS = JSON.stringify({
  'arm64-v8a': { fileName: 'app-arm64.apk', fileSize: 40, versionCode: 2005 },
  'armeabi-v7a': { fileName: 'app-v7.apk', fileSize: 30, versionCode: 1005 },
})

test.group('compareVersions', () => {
  test('the version name decides before the build number', ({ assert }) => {
    assert.isAbove(compareVersions('1.0.5', 5, '1.0.4', 2004), 0)
    assert.isBelow(compareVersions('1.0.4', 2004, '1.0.5', 5), 0)
    assert.isAbove(compareVersions('2.0.0', 1, '1.9.9', 9999), 0)
  })

  test('numbers are compared as numbers, not as text', ({ assert }) => {
    assert.isAbove(compareVersions('1.0.10', 1, '1.0.9', 1), 0)
    assert.isAbove(compareVersions('1.10.0', 1, '1.9.0', 1), 0)
  })

  test('the build number breaks a tie, and identical builds are equal', ({ assert }) => {
    assert.isAbove(compareVersions('1.0.5', 6, '1.0.5', 5), 0)
    assert.isBelow(compareVersions('1.0.5', 5, '1.0.5', 6), 0)
    assert.equal(compareVersions('1.0.5', 5, '1.0.5', 5), 0)
  })

  test('missing parts and odd names count as zero', ({ assert }) => {
    assert.equal(compareVersions('1', 0, '1.0.0', 0), 0)
    assert.equal(compareVersions('1.2', 0, '1.2.0', 0), 0)
    assert.isAbove(compareVersions('1.0.0', 0, '', 0), 0)
    assert.equal(compareVersions('v1.0.5+7', 3, '1.0.5', 3), 0)
  })
})

test.group('AppVersion files', () => {
  test('no splits: every device gets the main file', ({ assert }) => {
    const v = version({ abiFiles: null })
    assert.deepEqual(v.pickFile(['arm64-v8a']), { abi: null, fileName: 'app.apk', fileSize: 100, versionCode: 5 })
    assert.deepEqual(v.fileFor('arm64-v8a'), v.mainFile)
    assert.deepEqual(v.abiList, [])
    assert.deepEqual(v.allVersionCodes, [5])
    assert.deepEqual(v.allFileNames, ['app.apk'])
  })

  test('pickFile takes the first of the device ABIs that has a split', ({ assert }) => {
    const v = version({ abiFiles: SPLITS })
    assert.equal(v.pickFile(['arm64-v8a', 'armeabi-v7a']).abi, 'arm64-v8a')
    assert.equal(v.pickFile(['armeabi-v7a', 'arm64-v8a']).abi, 'armeabi-v7a')
    assert.deepEqual(v.pickFile(['x86_64', 'armeabi-v7a']), {
      abi: 'armeabi-v7a',
      fileName: 'app-v7.apk',
      fileSize: 30,
      versionCode: 1005,
    })
    assert.isNull(v.pickFile(['x86_64']).abi)
    assert.isNull(v.pickFile([]).abi)
  })

  test('fileFor falls back to the main file for an unknown or missing ABI', ({ assert }) => {
    const v = version({ abiFiles: SPLITS })
    assert.equal(v.fileFor('arm64-v8a').fileName, 'app-arm64.apk')
    assert.equal(v.fileFor('mips').fileName, 'app.apk')
    assert.equal(v.fileFor(null).fileName, 'app.apk')
    // Never a property of Object.prototype.
    assert.equal(v.fileFor('constructor').fileName, 'app.apk')
    assert.equal(v.fileFor('__proto__').fileName, 'app.apk')
  })

  test('all version codes and file names cover the main file and every split', ({ assert }) => {
    const v = version({ abiFiles: SPLITS })
    assert.sameMembers(v.allVersionCodes, [5, 2005, 1005])
    assert.sameMembers(v.allFileNames, ['app.apk', 'app-arm64.apk', 'app-v7.apk'])
    assert.deepEqual(v.abiList, ['arm64-v8a', 'armeabi-v7a'])
  })

  test('a broken abi_files value is treated as "no splits"', ({ assert }) => {
    for (const bad of ['not json', '[]', '"text"', 'null']) {
      const v = version({ abiFiles: bad })
      assert.deepEqual(v.abiMap, {}, bad)
      assert.isNull(v.pickFile(['arm64-v8a']).abi)
    }
  })

  test('isBlocked follows the status', ({ assert }) => {
    assert.isFalse(version({ status: 'published' }).isBlocked)
    assert.isTrue(version({ status: 'blocked' }).isBlocked)
  })
})
