import { test } from '@japa/runner'
import edge from 'edge.js'
import UsageDay from '#models/usage_day'
import { sampleUsage } from '#services/usage'

/* Admin → Usage: a row a day with the highest readings. */
test.group('Usage per day', (group) => {
  const day = '2001-02-03'
  group.each.setup(async () => {
    await UsageDay.query().where('day', day).delete()
    return async () => void (await UsageDay.query().where('day', day).delete())
  })

  test('a day keeps its highest rooms and viewers and its last storage reading', async ({ assert }) => {
    await sampleUsage({ day, live: { rooms: 2, viewers: 5 }, storage: 1000 })
    await sampleUsage({ day, live: { rooms: 4, viewers: 3 }, storage: 3000 })
    await sampleUsage({ day, live: { rooms: 1, viewers: 9 }, storage: 2000 })
    const rows = await UsageDay.query().where('day', day)
    assert.lengthOf(rows, 1)
    assert.include(rows[0].serialize(), { peakRooms: 4, peakViewers: 9 })
    assert.equal(Number(rows[0].storageBytes), 2000)
  })

  test('the admin page shows now and today', async ({ assert }) => {
    const { default: AdminUsageController } = await import('#controllers/admin/usage_controller')
    const html = (await new AdminUsageController().index({
      request: { input: () => undefined },
      view: edge.createRenderer().share({ csrfField: () => '', flashMessages: { has: () => false, get: () => '' } }),
    } as any)) as string
    assert.include(html, 'Rooms with someone inside')
    assert.include(html, 'Most viewers at once')
    assert.include(html, 'Traffic per day')
    assert.notInclude(html, 'No readings yet.')
  })
})
