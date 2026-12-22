import { test } from '@japa/runner'
import { browserName, cookieDevice, deviceCode, stateOf } from '#services/device_gate'

test.group('device gate helpers', () => {
  test('stateOf: a decision always wins, "new" follows the default', ({ assert }) => {
    assert.equal(stateOf('blocked', false), 'blocked')
    assert.equal(stateOf('blocked', true), 'blocked')
    assert.equal(stateOf('approved', true), 'approved')
    assert.equal(stateOf('new', false), 'approved')
    assert.equal(stateOf('new', true), 'pending')
  })

  test('deviceCode is a stable 6-character code per key', ({ assert }) => {
    const code = deviceCode('app:phone-12345678')
    assert.match(code, /^[0-9A-F]{6}$/)
    assert.equal(code, deviceCode('app:phone-12345678'))
    assert.notEqual(code, deviceCode('app:phone-12345679'))
  })

  test('cookieDevice reads only a well-formed tc_dev cookie', ({ assert }) => {
    const id = 'a'.repeat(32)
    assert.equal(cookieDevice(`tc_dev=${id}`), id)
    assert.equal(cookieDevice(`other=1; tc_dev=${id}; more=2`), id)
    assert.isNull(cookieDevice('tc_dev=short'))
    assert.isNull(cookieDevice(`xtc_dev=${id}`))
    assert.isNull(cookieDevice(`tc_dev=${'Z'.repeat(32)}`))
    assert.isNull(cookieDevice(undefined))
  })

  test('browserName names the browser and the system', ({ assert }) => {
    assert.equal(
      browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'),
      'Chrome · Windows'
    )
    assert.equal(
      browserName('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0'),
      'Edge · Windows'
    )
    assert.equal(browserName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605 Version/17.0 Safari/604.1'), 'Safari · iOS')
    assert.equal(browserName(undefined), 'Browser')
  })
})
