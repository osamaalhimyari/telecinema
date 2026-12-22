import { test } from '@japa/runner'
import Source from '#models/source'
import { invalidateSources } from '#services/sources/registry'
import { makeMember, makeOwner, uniq } from '#tests/helpers'

function title(id = `tt${uniq()}`) {
  return {
    mediaId: id,
    mediaType: 'movie',
    media: {
      id,
      name: 'Dune',
      type: 'movie',
      poster: 'https://example.test/dune.jpg',
      imdbRating: '8.0',
      genres: ['Sci-Fi'],
      year: 2021,
    },
  }
}

test.group('Favorites', () => {
  test('needs sign-in', async ({ client }) => {
    ;(await client.get('/api/favorites')).assertStatus(401)
    ;(await client.post('/api/favorites').json({ groupId: 1, ...title() })).assertStatus(401)
    ;(await client.delete('/api/favorites/tt1').qs({ groupId: 1 })).assertStatus(401)
  })

  test('save, list and remove a title in my group', async ({ client, assert }) => {
    const owner = await makeOwner()
    const fav = title()
    const saved = await client
      .post('/api/favorites')
      .bearerToken(owner.token)
      .json({ groupId: owner.group.id, ...fav })
    saved.assertStatus(200)
    assert.include(saved.body().data.favorite, {
      mediaId: fav.mediaId,
      mediaType: 'movie',
      groupId: owner.group.id,
      userId: owner.user.id,
    })

    const list = await client.get('/api/favorites').bearerToken(owner.token)
    list.assertStatus(200)
    assert.lengthOf(list.body().data.favorites, 1)
    assert.equal(list.body().data.favorites[0].mediaId, fav.mediaId)

    // Saving the same title again does not add a second row.
    ;(await client.post('/api/favorites').bearerToken(owner.token).json({ groupId: owner.group.id, ...fav })).assertStatus(200)
    assert.lengthOf((await client.get('/api/favorites').bearerToken(owner.token)).body().data.favorites, 1)

    const removed = await client
      .delete(`/api/favorites/${fav.mediaId}`)
      .qs({ groupId: owner.group.id })
      .bearerToken(owner.token)
    removed.assertStatus(200)
    assert.lengthOf((await client.get('/api/favorites').bearerToken(owner.token)).body().data.favorites, 0)
  })

  test('a favorite is shared with the group and hidden from everyone else', async ({ client, assert }) => {
    const owner = await makeOwner()
    const member = await makeMember(owner.group)
    const stranger = await makeOwner()
    const fav = title()
    await client.post('/api/favorites').bearerToken(owner.token).json({ groupId: owner.group.id, ...fav })

    const asMember = await client.get('/api/favorites').bearerToken(member.token)
    assert.deepEqual(asMember.body().data.favorites.map((f: any) => f.mediaId), [fav.mediaId])

    const asStranger = await client.get('/api/favorites').bearerToken(stranger.token)
    assert.deepEqual(asStranger.body().data.favorites, [])
    const peek = await client.get('/api/favorites').qs({ groupId: owner.group.id }).bearerToken(stranger.token)
    assert.deepEqual(peek.body().data.favorites, [])

    // A stranger can neither add to the group nor remove from it.
    const add = await client
      .post('/api/favorites')
      .bearerToken(stranger.token)
      .json({ groupId: owner.group.id, ...title() })
    add.assertStatus(404)
    add.assertBodyContains({ message: 'group_not_found' })
    const remove = await client
      .delete(`/api/favorites/${fav.mediaId}`)
      .qs({ groupId: owner.group.id })
      .bearerToken(stranger.token)
    remove.assertStatus(404)
    assert.lengthOf((await client.get('/api/favorites').bearerToken(owner.token)).body().data.favorites, 1)
  })

  test('the group is required and the body is validated', async ({ client }) => {
    const owner = await makeOwner()
    const noGroup = await client.post('/api/favorites').bearerToken(owner.token).json(title())
    noGroup.assertStatus(422)
    noGroup.assertBodyContains({ message: 'group_required' })
    const post = (body: Record<string, unknown>) =>
      client.post('/api/favorites').bearerToken(owner.token).json({ groupId: owner.group.id, ...body })
    ;(await post({ mediaType: 'movie' })).assertStatus(422)
    ;(await post({ ...title(), mediaType: 'podcast' })).assertStatus(422)
    ;(await post({ mediaId: 'tt1', mediaType: 'movie', media: { id: 'tt1' } })).assertStatus(422)
  })
})

test.group('Sources list', (group) => {
  // The list is cached for a minute; drop it around every change to the table.
  group.each.setup(() => invalidateSources())
  group.each.teardown(() => invalidateSources())

  const activeRows = () =>
    Source.query().whereNull('deleted_at').where('is_active', true).orderBy('sort_order', 'asc').orderBy('id', 'asc')

  test('needs sign-in', async ({ client }) => {
    ;(await client.get('/api/sources')).assertStatus(401)
  })

  test('lists the active sources with what each one offers', async ({ client, assert }) => {
    const { token } = await makeOwner()
    const rows = await activeRows()
    assert.isNotEmpty(rows, 'the sources migration ships at least one source')

    const response = await client.get('/api/sources').bearerToken(token)
    response.assertStatus(200)
    const sources = response.body().data.sources
    assert.deepEqual(sources.map((s: any) => s.key), rows.map((r) => r.key))
    for (const source of sources) {
      assert.properties(source, ['key', 'name', 'label', 'icon', 'supports', 'kind', 'hasEpisodes', 'hasResolve', 'sites'])
      assert.oneOf(source.kind, ['direct', 'magnet'])
      assert.equal(source.label, source.name.en)
      assert.isArray(source.sites)
    }
  })

  test('the label follows the language, and ?type= keeps only the sources for it', async ({ client, assert }) => {
    const { token } = await makeOwner()
    const rows = await activeRows()

    const arabic = await client.get('/api/sources').qs({ lang: 'ar' }).bearerToken(token)
    for (const source of arabic.body().data.sources) assert.equal(source.label, source.name.ar)

    for (const type of ['movie', 'series'] as const) {
      const response = await client.get('/api/sources').qs({ type }).bearerToken(token)
      response.assertStatus(200)
      const expected = rows.filter((r) => (type === 'movie' ? r.supportsMovies : r.supportsSeries)).map((r) => r.key)
      assert.sameMembers(response.body().data.sources.map((s: any) => s.key), expected)
      for (const source of response.body().data.sources) assert.include(source.supports, type)
    }
  })

  test('a source switched off, or one whose script is missing, has no button', async ({ client, assert }) => {
    const { token } = await makeOwner()
    const first = await activeRows().firstOrFail()
    const ghostKey = `zz-ghost-${uniq()}`
    const ghost = await Source.create({
      key: ghostKey,
      nameEn: 'Ghost',
      nameAr: 'Ghost',
      icon: 'link',
      supportsMovies: true,
      supportsSeries: true,
      version: 0,
      isActive: true,
      sortOrder: 999,
    })
    first.isActive = false
    await first.save()
    invalidateSources()
    try {
      const response = await client.get('/api/sources').bearerToken(token)
      response.assertStatus(200)
      const keys = response.body().data.sources.map((s: any) => s.key)
      assert.notInclude(keys, first.key)
      assert.notInclude(keys, ghostKey)
    } finally {
      first.isActive = true
      await first.save()
      await ghost.delete()
    }
  })

  test('a source key that is not a key is refused without running anything', async ({ client }) => {
    const { token } = await makeOwner()
    const bad = await client.post('/api/sources/NOT_A_KEY/find').bearerToken(token).json({ name: 'Dune' })
    bad.assertStatus(404)
    bad.assertBodyContains({ message: 'source_not_available' })
  })
})
