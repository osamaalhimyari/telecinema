import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import MediaHelper from '#models/media_helper'
import StorageHelper from '#models/storage_helper'
import UsageDay from '#models/usage_day'
import { buildTrafficChart, chartRange, daysFromJson, shortBytes } from '#services/traffic_chart'
import { sampleUsage } from '#services/usage'
import { liveTotals } from '#start/socket'

/** Adds every server's bytes of a day into one line of the chart. */
function summed(maps: (Map<string, number> | null)[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const days of maps) {
    if (!days) continue
    for (const [day, bytes] of days) out.set(day, (out.get(day) ?? 0) + bytes)
  }
  return out
}

/**
 * Admin → Usage: rooms and viewers now, then one row a day — the most rooms
 * and viewers at one time, storage in use and the traffic the storage and
 * media servers report for that day.
 */
export default class AdminUsageController {
  async index({ request, view }: HttpContext) {
    const range = chartRange(request.input('days'))
    // A reading now, so today's row is there when the page opens.
    await sampleUsage().catch(() => null)

    const storage = summed((await StorageHelper.all()).map((h) => daysFromJson(h.trafficDays, 'served')))
    const media = summed((await MediaHelper.all()).map((h) => daysFromJson(h.trafficDays, 'out')))

    const since = DateTime.utc().startOf('day').minus({ days: range - 1 }).toFormat('yyyy-LL-dd')
    const rows = await UsageDay.query().where('day', '>=', since).orderBy('day', 'desc')
    const days = rows.map((r) => ({
      day: DateTime.fromISO(r.day).toFormat('dd LLL yyyy'),
      peakRooms: r.peakRooms,
      peakViewers: r.peakViewers,
      storage: r.storageBytes === null ? '—' : shortBytes(Number(r.storageBytes)),
      storageTraffic: storage.has(r.day) ? shortBytes(storage.get(r.day)!) : '—',
      mediaTraffic: media.has(r.day) ? shortBytes(media.get(r.day)!) : '—',
    }))

    return view.render('admin/usage/index', {
      now: liveTotals(),
      days,
      range,
      chart: buildTrafficChart(
        [
          { name: 'Storage servers (videos sent to viewers)', days: storage },
          { name: 'Media servers (cameras and live voice sent)', days: media },
        ].filter((s) => s.days.size > 0),
        range
      ),
      chartTitle: 'Traffic per day',
      chartPath: '/admin/usage',
      chartNote:
        'Traffic is what the storage and media servers report. Videos sent by this server itself are not measured.',
    })
  }
}
