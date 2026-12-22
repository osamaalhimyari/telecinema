/*
 * "Which title is meant" in the TopCinema script (rankPages / parsePage).
 * The cases are plain functions so they run two ways:
 *   node tests/unit/sources/topcinema_match.cases.mjs      (no app, no database)
 *   node ace test unit                                      (through topcinema_match.spec.ts)
 * The same cases are in the app: watch_aprty_app/test/topcinema_match_test.dart
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { parsePage, rankPages } from '../../../resources/sources/topcinema/index.js'

const HOST = 'https://web6.topcinema.fan'
const page = (slug) => ({ raw: `${HOST}/${encodeURIComponent(slug)}/`, dec: `${HOST}/${slug}/` })
const film = (slug) => page(`فيلم-${slug}-مترجم-اون-لاين`)
const season = (slug, ord = 'الاول') => ({
  raw: `${HOST}/series/${encodeURIComponent(`مسلسل-${slug}-الموسم-${ord}-مترجم`)}/`,
  dec: `${HOST}/series/مسلسل-${slug}-الموسم-${ord}-مترجم/`,
})
const episode = (slug, ord, n) => page(`مسلسل-${slug}-الموسم-${ord}-الحلقة-${n}-مترجمة`)
// What the site's search for "dune" lists, in its order, after a homepage link.
const DUNE = [page('category/افلام-انمي-2'), film('dune-part-three-2026'), film('dune-part-two-2024'), film('dune-2021')]
const titles = (r) => r.list.map((g) => g.title)

export const cases = [
  ['parsePage reads movie, season and episode urls', () => {
    assert.deepEqual(parsePage(film('dune-2021').dec), { kind: 'movie', slug: 'dune-2021', ord: null, episode: false })
    assert.deepEqual(parsePage(`${HOST}/فيلم-dune-2021-مترجم/`), { kind: 'movie', slug: 'dune-2021', ord: null, episode: false })
    assert.deepEqual(parsePage(season('breaking-bad').dec), { kind: 'series', slug: 'breaking-bad', ord: 'الاول', episode: false })
    assert.deepEqual(parsePage(`${HOST}/series/مسلسل-chernobyl-مترجم/`), { kind: 'series', slug: 'chernobyl', ord: null, episode: false })
    assert.deepEqual(parsePage(episode('breaking-bad', 'الخامس', '16-والاخيرة').dec), { kind: 'series', slug: 'breaking-bad', ord: 'الخامس', episode: true })
    assert.equal(parsePage(`${HOST}/category/افلام-انمي-2/`), null)
  }],
  ['dune + 2021: the 2021 film is certain, though the search lists it last', () => {
    const r = rankPages(DUNE, 'movie', 'dune', '2021')
    assert.equal(r.certain?.slug, 'dune-2021')
    assert.equal(r.certain.urls[0], film('dune-2021').raw)
    assert.equal(r.list[0], r.certain)
  }],
  ['dune without a year, next to its sequels: not sure, the exact title first', () => {
    const r = rankPages(DUNE, 'movie', 'dune', null)
    assert.equal(r.certain, null)
    assert.deepEqual(titles(r), ['Dune (2021)', 'Dune Part Three (2026)', 'Dune Part Two (2024)'])
  }],
  ['dune without a year when it is the only title found: certain', () => {
    assert.equal(rankPages([DUNE[0], DUNE[3]], 'movie', 'dune', null).certain?.slug, 'dune-2021')
  }],
  ['dune without a year and two films called dune: not sure, 3+ candidates, exact titles first', () => {
    const r = rankPages([...DUNE, film('dune-1984')], 'movie', 'dune', null)
    assert.equal(r.certain, null)
    assert.deepEqual(titles(r), ['Dune (2021)', 'Dune (1984)', 'Dune Part Three (2026)', 'Dune Part Two (2024)'])
  }],
  ['dune + 1984 when the site only has 2021 and the sequels: not sure', () => {
    const r = rankPages(DUNE, 'movie', 'dune', '1984')
    assert.equal(r.certain, null)
    assert.deepEqual(titles(r), ['Dune (2021)', 'Dune Part Two (2024)', 'Dune Part Three (2026)'])
  }],
  ['only related titles: not sure, closest year first', () => {
    const r = rankPages(DUNE.slice(0, 3), 'movie', 'dune', '2024')
    assert.equal(r.certain, null)
    assert.deepEqual(titles(r), ['Dune Part Two (2024)', 'Dune Part Three (2026)'])
  }],
  ['a canonical guess that exists is a candidate; with the year in it, it is certain', () => {
    const guess = page('فيلم-dune-2021-مترجم')
    const r = rankPages([guess, ...DUNE], 'movie', 'dune', '2021')
    assert.equal(r.certain?.slug, 'dune-2021')
    assert.deepEqual(r.certain.urls, [guess.raw, film('dune-2021').raw])
  }],
  ['a guess without a year next to the same title with a year: not sure unless the year is wanted', () => {
    const pages = [page('فيلم-dune-مترجم'), ...DUNE]
    assert.equal(rankPages(pages, 'movie', 'dune', null).certain, null)
    assert.equal(rankPages(pages, 'movie', 'dune', '2021').certain?.slug, 'dune-2021')
  }],
  ['the only exact title, no year on either side: certain', () => {
    const r = rankPages([film('heat'), film('heat-wave-2020')], 'movie', 'heat', null)
    assert.equal(r.certain?.slug, 'heat')
    assert.equal(r.certain.title, 'Heat')
  }],
  ['the only exact title has no year in its url and a year is wanted: certain (nothing says otherwise)', () => {
    assert.equal(rankPages([season('breaking-bad')], 'series', 'breaking-bad', '2008').certain?.slug, 'breaking-bad')
    assert.equal(rankPages([film('heat')], 'movie', 'heat', '1995').certain?.slug, 'heat')
  }],
  ['homepage content for an unmatched search is ignored', () => {
    const home = [film('savage-house-2026'), season('house-of-the-dragon'), page('category/افلام-انمي-2')]
    assert.deepEqual(rankPages(home, 'movie', 'zzqqxxyy', null), { certain: null, list: [] })
    assert.deepEqual(rankPages(home, 'series', 'dune', '2021').list, [])
  }],
  ['whole words only: killhouse is not house; the-last-house is related, not exact', () => {
    const r = rankPages([film('killhouse-2026'), film('the-last-house-2026')], 'movie', 'house', null)
    assert.equal(r.certain, null)
    assert.deepEqual(titles(r), ['The Last House (2026)'])
  }],
  ['an Arabic name in front of the English one is the same title', () => {
    const r = rankPages([episode('فخ-الفئران-mousetrap', 'الاول', 2), episode('فخ-الفئران-mousetrap', 'الاول', 1)], 'series', 'mousetrap', null)
    assert.equal(r.certain?.slug, 'فخ-الفئران-mousetrap')
    assert.equal(r.certain.title, 'فخ الفئران Mousetrap')
    assert.deepEqual(r.certain.ords, ['الاول'])
    assert.deepEqual(r.certain.urls, [])
  }],
  ['a series search lists episodes: one candidate per show, movies left out', () => {
    const found = [
      film('savage-house-2026'),
      episode('house-of-the-dragon', 'الثالث', 8),
      episode('house-of-the-dragon', 'الاول', 10),
      episode('little-house-on-the-prairie', 'الاول', 1),
    ]
    const r = rankPages(found, 'series', 'house', null)
    assert.equal(r.certain, null)
    assert.deepEqual(titles(r), ['House Of The Dragon', 'Little House On The Prairie'])
    assert.deepEqual(r.list[0].ords, ['الثالث', 'الاول'])
  }],
  ['a title that ends in a number that looks like a year', () => {
    const r = rankPages([film('blade-runner-2049-2017'), film('blade-runner-1982')], 'movie', 'blade-runner-2049', '2017')
    assert.equal(r.certain?.slug, 'blade-runner-2049-2017')
    assert.equal(r.certain.title, 'Blade Runner 2049 (2017)')
    assert.equal(rankPages([film('1917-2019')], 'movie', '1917', '2019').certain?.title, '1917 (2019)')
  }],
  ['the year typed in the name ("dune 2021")', () => {
    assert.equal(rankPages(DUNE, 'movie', 'dune-2021', '2021').certain?.slug, 'dune-2021')
    assert.equal(rankPages(DUNE, 'movie', 'dune-2021', null).certain?.slug, 'dune-2021')
  }],
]

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = 0
  for (const [name, run] of cases) {
    try {
      run()
      console.log(`ok   ${name}`)
    } catch (e) {
      failed++
      console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 12).join('\n     ')}`)
    }
  }
  console.log(`${cases.length - failed}/${cases.length} passed`)
  process.exitCode = failed ? 1 : 0
}
