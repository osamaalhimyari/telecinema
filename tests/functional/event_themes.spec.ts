import { readFile, readdir } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import EventTheme from '#models/event_theme'
import {
  ThemeError,
  activeEventTheme,
  eventThemeHead,
  parseTheme,
  refreshEventTheme,
  setActiveEventTheme,
  themeDay,
  themeToStoredJson,
  themeToday,
} from '#services/event_themes'

// The page helpers load only in the web server; the page tests need them.
await import('#start/view')

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#ff0000"/></svg>'

function file(extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    format: 1,
    key: 'zztest-theme',
    name: { en: 'Test theme', ar: 'تجربة' },
    colors: { dark: { accent: '#FF8800', background: '#101010' } },
    particles: [{ kind: 'fall', glyphs: ['❄'], count: 10 }],
    character: { svg: SVG, motion: 'cross' },
    ...extra,
  })
}

function refused(assert: any, text: string, about: RegExp) {
  try {
    parseTheme(text)
  } catch (error) {
    assert.instanceOf(error, ThemeError)
    assert.match((error as Error).message, about)
    return
  }
  assert.fail(`accepted, expected a refusal about ${about}`)
}

async function clean() {
  await EventTheme.query().delete()
  await refreshEventTheme()
}

test.group('Event themes / the theme file', () => {
  test('a good file is kept, with defaults and only the known keys', ({ assert }) => {
    const theme = parseTheme(file({ extra: 'ignored', css: 'body{display:none}' }))
    assert.deepEqual(Object.keys(theme).sort(), [
      'character',
      'colors',
      'format',
      'key',
      'moreCharacters',
      'name',
      'particles',
    ])
    // Nothing falls and no further character unless the file says so.
    assert.isUndefined(theme.character?.drops)
    assert.deepEqual(theme.moreCharacters, [])
    assert.equal(theme.colors.dark?.accent, '#ff8800')
    assert.isUndefined(theme.colors.light)
    assert.deepEqual(theme.particles[0].size, [10, 22])
    assert.equal(theme.character?.lane, 'top')
    // One picture is one frame.
    assert.deepEqual(theme.character?.frames, [SVG])
    assert.equal(theme.character?.fps, 8)
    assert.equal(theme.character?.every, 30)
  })

  test('the four shipped theme files are valid', async ({ assert }) => {
    const dir = app.makePath('resources/themes')
    const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
    assert.deepEqual(names, [
      'theme-christmas.json',
      'theme-eid-al-fitr.json',
      'theme-halloween.json',
      'theme-ramadan.json',
    ])
    for (const name of names) {
      const theme = parseTheme(await readFile(`${dir}/${name}`, 'utf8'))
      // An animated character, and drawn particles (no symbols or emoji).
      assert.isAbove(theme.character?.frames.length ?? 0, 3, name)
      assert.isAbove(theme.particles.length, 0, name)
      assert.isTrue(theme.particles.every((p) => p.pictures.length > 0 && p.glyphs.length === 0), name)
      assert.isDefined(theme.colors.dark, name)
      assert.isDefined(theme.colors.light, name)
    }
  })

  test('a file that is not a plain description is refused, naming the field', ({ assert }) => {
    refused(assert, 'not json', /not valid JSON/)
    refused(assert, file({ format: 2 }), /format/)
    refused(assert, file({ key: 'Bad Key' }), /key/)
    refused(assert, file({ colors: { dark: { accent: 'red' } } }), /colors\.dark\.accent/)
    refused(assert, file({ colors: { dark: { accent: '#fff;}body{display:none' } } }), /colors\.dark\.accent/)
    refused(assert, file({ particles: [{ kind: 'explode', glyphs: ['x'], count: 3 }] }), /particles\[0\]\.kind/)
    refused(assert, file({ particles: [{ kind: 'fall', glyphs: ['<b>'], count: 3 }] }), /glyphs\[0\]/)
    refused(assert, file({ particles: [{ kind: 'fall', glyphs: ['x'], count: 500 }] }), /count/)
    refused(
      assert,
      file({ particles: [1, 2].map(() => ({ kind: 'fall', glyphs: ['x'], count: 60 })) }),
      /too many/
    )
    refused(assert, file({ character: { svg: SVG, motion: 'dance' } }), /character\.motion/)
    refused(assert, file({ character: { svg: '<div>hi</div>', motion: 'cross' } }), /start with <svg/)
    refused(assert, 'x'.repeat(410 * 1024), /too large/)
  })

  test('a picture that could run or load something is refused', ({ assert }) => {
    const bad = [
      '<script>alert(1)</script>',
      '<circle onload="alert(1)" r="1"/>',
      '<a href="https://example.com"><circle r="1"/></a>',
      '<image href="https://example.com/x.png"/>',
      '<use href="other.svg#x"/>',
      '<rect fill="url(https://example.com/x)"/>',
      '<foreignObject><p>x</p></foreignObject>',
      '<style>circle{fill:red}</style>',
      '<animate attributeName="r" to="5"/>',
      '<circle r="1" style="background:url(javascript:alert(1))"/>',
    ]
    for (const inner of bad) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`
      refused(assert, file({ character: { svg, motion: 'cross' } }), /plain picture/)
    }
    // A gradient inside the same picture is fine.
    const ok = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/></svg>`
    assert.equal(parseTheme(file({ character: { svg: ok, motion: 'peek' } })).character?.motion, 'peek')
  })
})

test.group('Event themes / what clients get', (group) => {
  group.each.setup(clean)
  group.each.teardown(clean)

  test('no theme: the app gets null and pages get nothing', async ({ client, assert }) => {
    const answer = await client.get('/api/theme')
    answer.assertStatus(200)
    assert.deepEqual(answer.body().data, { revision: null, theme: null })
    assert.equal(eventThemeHead(), '')
    const home = await client.get('/')
    // The page really rendered, without a theme.
    assert.include(home.text(), '/css/app.css')
    assert.notInclude(home.text(), 'event_theme.js')
  })

  test('the active theme reaches the app, the launch check and the website', async ({ client, assert }) => {
    const config = parseTheme(file())
    const row = await EventTheme.create({ key: config.key, name: config.name.en, config: JSON.stringify(config) })
    await refreshEventTheme()
    // Uploaded but not activated: nobody sees it.
    assert.isNull(activeEventTheme())

    await setActiveEventTheme(row.id)
    const answer = await client.get('/api/theme')
    const data = answer.body().data
    assert.equal(data.theme.key, 'zztest-theme')
    assert.equal(data.theme.character.motion, 'cross')
    assert.match(data.revision, /^zztest-theme\.\d+$/)

    const check = await client.get('/api/app/version').qs({ versionName: '1.0.0', versionCode: 1 })
    assert.equal(check.body().data.features.theme, data.revision)

    const page = (await client.get('/')).text()
    assert.include(page, "html[data-theme='dark']{--accent:#ff8800;--bg:#101010}")
    assert.include(page, '/js/event_theme.js')
    // The pictures are not in the page: they come once, from an address that
    // changes with the theme, as data inside a script (never as page markup).
    assert.notInclude(page, 'viewBox')
    assert.include(page, `/theme-effects.js?v=${encodeURIComponent(data.revision)}`)
    const effects = await client.get('/theme-effects.js').qs({ v: data.revision })
    assert.match(effects.header('cache-control') ?? '', /immutable/)
    assert.isTrue(effects.text().startsWith('window.EVENT_THEME={"key":"zztest-theme"'))
    assert.notInclude(effects.text(), '<')
    // Another theme's address gives nothing, and is not kept.
    const stale = await client.get('/theme-effects.js').qs({ v: 'zztest-theme.1' })
    assert.equal(stale.text(), '')
    assert.equal(stale.header('cache-control'), 'no-store')

    // Admin pages are never themed.
    const admin = (await client.get('/admin/login')).text()
    assert.notInclude(admin, 'event_theme.js')
    assert.notInclude(admin, 'theme-effects.js')

    await setActiveEventTheme(null)
    assert.equal((await client.get('/api/theme')).body().data.theme, null)
    assert.notInclude((await client.get('/')).text(), 'event_theme.js')
    assert.equal((await client.get('/theme-effects.js').qs({ v: data.revision })).text(), '')
  })

  test('animation frames and particle pictures: accepted, and each one checked', ({ assert }) => {
    const theme = parseTheme(
      file({
        particles: [{ kind: 'fall', pictures: [SVG, SVG], glyphs: ['x'], count: 10, size: [2, 30] }],
        character: { frames: [SVG, SVG, SVG], fps: 12, width: 92, motion: 'cross' },
      })
    )
    assert.deepEqual(theme.particles[0].pictures, [SVG, SVG])
    // Pictures win: the glyphs are dropped.
    assert.deepEqual(theme.particles[0].glyphs, [])
    assert.equal(theme.character?.frames.length, 3)
    assert.equal(theme.character?.fps, 12)

    const bad = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>'
    refused(assert, file({ character: { frames: [SVG, bad], motion: 'cross' } }), /character\.frames\[1\].*plain picture/)
    refused(assert, file({ particles: [{ kind: 'fall', pictures: [SVG, bad], count: 3 }] }), /particles\[0\]\.pictures\[1\].*plain picture/)
    refused(assert, file({ particles: [{ kind: 'fall', pictures: ['<b>x</b>'], count: 3 }] }), /pictures\[0\] must start with <svg/)
    refused(assert, file({ particles: [{ kind: 'fall', count: 3 }] }), /needs pictures/)
    refused(assert, file({ character: { frames: Array(13).fill(SVG), motion: 'cross' } }), /1 to 12/)
    const other = SVG.replace('0 0 10 10', '0 0 20 10')
    refused(assert, file({ character: { frames: [SVG, other], motion: 'cross' } }), /same viewBox/)
    const filter = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><filter id="b"/><circle r="4"/></svg>'
    refused(assert, file({ particles: [{ kind: 'fall', pictures: [filter], count: 3 }] }), /plain picture/)
  })

  test('a character may let a picture fall, and a theme may have further characters', ({ assert }) => {
    const theme = parseTheme(
      file({
        character: { svg: SVG, motion: 'cross', drops: { pictures: [SVG, SVG], from: [0.1, 0.4], size: 7, speed: 9 } },
        moreCharacters: [{ frames: [SVG, SVG], motion: 'peek', every: 40, drops: { pictures: [SVG] } }],
      })
    )
    assert.deepEqual(theme.character?.drops, { pictures: [SVG, SVG], from: [0.1, 0.4], size: 7 })
    assert.equal(theme.moreCharacters.length, 1)
    assert.equal(theme.moreCharacters[0].motion, 'peek')
    assert.equal(theme.moreCharacters[0].every, 40)
    // Defaults: from the middle of the character.
    assert.deepEqual(theme.moreCharacters[0].drops, { pictures: [SVG], from: [0.5, 0.5], size: 8 })
    // Further characters alone are a theme too.
    assert.isNull(parseTheme(file({ character: null, moreCharacters: [{ svg: SVG, motion: 'float' }] })).character)

    const bad = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>'
    const drops = (d: unknown) => file({ character: { svg: SVG, motion: 'cross', drops: d } })
    refused(assert, drops({ pictures: [SVG, bad] }), /character\.drops\.pictures\[1\].*plain picture/)
    refused(assert, drops({ pictures: [] }), /character\.drops\.pictures must list 1 to 8/)
    refused(assert, drops({ pictures: Array(9).fill(SVG) }), /1 to 8/)
    refused(assert, drops({ pictures: [SVG], from: [0.5, 2] }), /character\.drops\.from\[1\]/)
    refused(assert, drops({ pictures: [SVG], from: 0.5 }), /character\.drops\.from/)
    refused(assert, drops({ pictures: [SVG], size: 90 }), /character\.drops\.size/)
    refused(assert, file({ moreCharacters: Array(3).fill({ svg: SVG, motion: 'peek' }) }), /at most 2/)
    refused(assert, file({ moreCharacters: [{ svg: SVG, motion: 'dance' }] }), /moreCharacters\[0\]\.motion/)
    refused(assert, file({ moreCharacters: [{ svg: bad, motion: 'peek' }] }), /moreCharacters\[0\]\.svg.*plain picture/)
    refused(assert, file({ moreCharacters: [7] }), /moreCharacters\[0\]/)
  })

  test('stored as plain ASCII, so emoji survive any database charset', async ({ assert }) => {
    const config = parseTheme(file({ particles: [{ kind: 'rise', glyphs: ['🦇', '❄'], count: 4 }], name: { en: 'Bats', ar: 'خفافيش' } }))
    const text = themeToStoredJson(config)
    assert.match(text, /^[\x00-\x7f]+$/)
    const back = parseTheme(text)
    assert.deepEqual(back.particles[0].glyphs, ['🦇', '❄'])
    assert.equal(back.name.ar, 'خفافيش')
  })

  test('Admin → Themes needs an admin sign-in', async ({ client, assert }) => {
    for (const request of [
      client.get('/admin/themes'),
      client.post('/admin/themes'),
      client.post('/admin/themes/off'),
      client.post('/admin/themes/1/activate'),
      client.post('/admin/themes/1/schedule').form({ startsOn: '2026-12-20', endsOn: '2027-01-02' }),
      client.post('/admin/themes/1/delete'),
      client.get('/admin/themes/1/download'),
    ]) {
      const answer = await request.redirects(0)
      assert.notEqual(answer.status(), 200)
      assert.notInclude(answer.text(), 'Add a theme')
    }
    assert.equal(await EventTheme.query().count('* as n').then((r) => Number(r[0].$extras.n)), 0)
  })

  test('only one theme is active at a time', async ({ assert }) => {
    const a = await EventTheme.create({ key: 'zztest-a', name: 'A', config: file({ key: 'zztest-a' }) })
    const b = await EventTheme.create({ key: 'zztest-b', name: 'B', config: file({ key: 'zztest-b' }) })
    await setActiveEventTheme(a.id)
    await setActiveEventTheme(b.id)
    const live = await EventTheme.query().where('active', true)
    assert.deepEqual(live.map((r) => r.key), ['zztest-b'])
    assert.equal(activeEventTheme()?.key, 'zztest-b')
  })

  test('a theme with dates shows by itself on those days, and one switched on by hand comes first', async ({
    client,
    assert,
  }) => {
    const xmas = await EventTheme.create({
      key: 'zztest-xmas',
      name: 'Xmas',
      config: file({ key: 'zztest-xmas' }),
      startsOn: '2026-12-20',
      endsOn: '2027-01-02',
    })
    const newYear = await EventTheme.create({
      key: 'zztest-ny',
      name: 'New year',
      config: file({ key: 'zztest-ny' }),
      startsOn: '2026-12-31',
      endsOn: '2027-01-01',
    })
    const plain = await EventTheme.create({ key: 'zztest-plain', name: 'Plain', config: file({ key: 'zztest-plain' }) })
    await refreshEventTheme()

    // Before, on the first and last day (both included), and after.
    assert.isNull(activeEventTheme('2026-12-19'))
    assert.equal(activeEventTheme('2026-12-20')?.key, 'zztest-xmas')
    assert.isTrue(activeEventTheme('2026-12-25')?.scheduled)
    assert.equal(activeEventTheme('2027-01-02')?.key, 'zztest-xmas')
    assert.isNull(activeEventTheme('2027-01-03'))
    // Two at once: the one that started last.
    assert.equal(activeEventTheme('2026-12-31')?.key, 'zztest-ny')
    assert.equal(activeEventTheme('2027-01-01')?.key, 'zztest-ny')

    // Switched on by hand: it comes first, on any day; off again: the dates decide.
    await setActiveEventTheme(plain.id)
    assert.equal(activeEventTheme('2026-12-25')?.key, 'zztest-plain')
    assert.isFalse(activeEventTheme('2026-12-25')?.scheduled)
    assert.equal(activeEventTheme('2026-06-01')?.key, 'zztest-plain')
    await setActiveEventTheme(null)
    assert.equal(activeEventTheme('2026-12-25')?.key, 'zztest-xmas')
    assert.isNull(activeEventTheme('2026-06-01'))

    // Dates that include today reach the app and the website with nothing switched on.
    xmas.startsOn = themeToday()
    xmas.endsOn = themeToday()
    await xmas.save()
    newYear.startsOn = null
    newYear.endsOn = null
    await newYear.save()
    await refreshEventTheme()
    const data = (await client.get('/api/theme')).body().data
    assert.equal(data.theme.key, 'zztest-xmas')
    const check = await client.get('/api/app/version').qs({ versionName: '1.0.0', versionCode: 1 })
    assert.equal(check.body().data.features.theme, data.revision)
    assert.include((await client.get('/')).text(), `/theme-effects.js?v=${encodeURIComponent(data.revision)}`)
    assert.include((await client.get('/theme-effects.js').qs({ v: data.revision })).text(), 'window.EVENT_THEME=')

    // A row with half a schedule, or a date that is not one, never shows.
    xmas.startsOn = '2026-02-30'
    await xmas.save()
    await refreshEventTheme()
    assert.isNull(activeEventTheme())
    assert.equal((await client.get('/api/theme')).body().data.theme, null)
  })

  test('Admin → Themes: dates are saved, checked and removed, and the page shows them', async ({ assert }) => {
    const { default: ThemesController } = await import('#controllers/admin/themes_controller')
    const { default: edge } = await import('edge.js')
    const admin = new ThemesController()
    const row = await EventTheme.create({ key: 'zztest-dated', name: 'Dated', config: file({ key: 'zztest-dated' }) })
    // The action, as the admin's form calls it; the answer is the message shown.
    const save = async (startsOn: string, endsOn: string) => {
      const said: Record<string, string> = {}
      await admin.schedule({
        params: { id: row.id },
        request: { input: (name: string) => ({ startsOn, endsOn })[name] },
        response: { redirect: (to: string) => to },
        session: { flash: (kind: string, text: string) => (said[kind] = text) },
      } as any)
      await row.refresh()
      return said
    }
    const page = () =>
      admin.index({
        view: edge.createRenderer().share({
          csrfField: () => '',
          flashMessages: { has: () => false, get: () => '' },
        }),
      } as any) as Promise<string>

    assert.match((await save('2026-12-20', '')).error, /both dates/)
    assert.match((await save('2026-12-20', '2026-12-32')).error, /both dates/)
    assert.match((await save('2027-01-02', '2026-12-20')).error, /before the first day/)
    assert.isNull(row.startsOn)

    const today = themeToday()
    assert.match((await save(today, '2099-01-01')).success, /will show by itself/)
    assert.deepEqual([row.startsOn, row.endsOn], [today, '2099-01-01'])
    assert.equal(activeEventTheme()?.key, 'zztest-dated')
    let html = await page()
    assert.include(html, `action="/admin/themes/${row.id}/schedule"`)
    assert.include(html, `name="startsOn" value="${today}"`)
    assert.include(html, 'name="endsOn" value="2099-01-01"')
    assert.include(html, 'Live by date')

    // Not started yet, then over.
    await save('2098-01-01', '2099-01-01')
    assert.isNull(activeEventTheme())
    assert.include(await page(), 'Scheduled')
    await save('2020-01-01', '2020-01-02')
    html = await page()
    assert.include(html, 'These dates are over.')
    assert.notInclude(html, 'Scheduled')

    assert.match((await save('', '')).success, /no dates/)
    assert.deepEqual([row.startsOn, row.endsOn], [null, null])
    assert.notInclude(await page(), 'Live by date')
  })

  test('a day is YYYY-MM-DD and a real date', ({ assert }) => {
    assert.equal(themeDay('2026-12-25'), '2026-12-25')
    assert.equal(themeDay('2028-02-29'), '2028-02-29')
    for (const bad of ['2026-02-30', '2026-13-01', '25-12-2026', '2026-12-25T00:00', '', null, 20261225]) {
      assert.isNull(themeDay(bad), String(bad))
    }
    assert.match(themeToday(), /^\d{4}-\d{2}-\d{2}$/)
  })
})
