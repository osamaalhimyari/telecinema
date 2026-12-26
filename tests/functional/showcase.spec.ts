import { test } from '@japa/runner'
import { resetShowcase, showcaseItems } from '#services/showcase'

/**
 * The posters on the sign-in screens. Cinemeta is replaced by a fake here, so
 * the test never leaves the machine.
 */
test.group('Sign-in showcase', (group) => {
  const realFetch = globalThis.fetch
  let calls = 0
  let fail = false

  group.each.setup(() => {
    resetShowcase()
    calls = 0
    fail = false
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input?.url ?? input)
      if (!url.startsWith('https://v3-cinemeta.strem.io/')) return realFetch(input, init)
      calls++
      if (fail) return new Response('down', { status: 503 })
      const type = url.includes('/movie/') ? 'movie' : 'series'
      const metas = [
        { name: `${type} one`, poster: `https://img.example/${type}1.jpg` },
        { name: `${type} bad`, poster: 'javascript:alert(1)' },
        { name: '', poster: `https://img.example/${type}x.jpg` },
        { name: `${type} two`, poster: `https://img.example/${type}2.jpg` },
      ]
      return new Response(JSON.stringify({ metas }), { headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    return () => {
      globalThis.fetch = realFetch
    }
  })

  test('it is public and gives only names and https posters, movies and series mixed', async ({ client, assert }) => {
    const res = await client.get('/api/showcase')
    res.assertStatus(200)
    assert.deepEqual(res.body().data.items, [
      { name: 'movie one', poster: 'https://img.example/movie1.jpg', type: 'movie' },
      { name: 'series one', poster: 'https://img.example/series1.jpg', type: 'series' },
      { name: 'movie two', poster: 'https://img.example/movie2.jpg', type: 'movie' },
      { name: 'series two', poster: 'https://img.example/series2.jpg', type: 'series' },
    ])
    // A second visitor is served from memory.
    await client.get('/api/showcase')
    assert.equal(calls, 2)
  })

  test('when the catalogue is down the last list is kept, and with none the answer is empty', async ({ assert }) => {
    fail = true
    assert.deepEqual(await showcaseItems(), [])
    fail = false
    // Not asked again for a few minutes after a failure…
    assert.deepEqual(await showcaseItems(), [])
    // …then it is, and the list arrives.
    const later = Date.now() + 6 * 60 * 1000
    assert.lengthOf(await showcaseItems(later), 4)
    fail = true
    assert.lengthOf(await showcaseItems(later + 7 * 60 * 60 * 1000), 4)
  })
})
