/*
|--------------------------------------------------------------------------
| Traffic line chart (admin)
|--------------------------------------------------------------------------
|
| Turns "bytes per day" of each helper into the points of an SVG line chart.
| There is no fixed top: the vertical axis follows the highest day shown, so
| the lines go up and down with real use. Drawn by the view
| `resources/views/partials/traffic_chart.edge`; no chart library.
|
*/

import { DateTime } from 'luxon'

export interface TrafficSeries {
  name: string
  /** `YYYY-MM-DD` → bytes that day. */
  days: Map<string, number>
}

export const CHART_RANGES = [7, 30, 90] as const
const COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)']

const W = 720
const H = 240
const LEFT = 56
const RIGHT = 12
const TOP = 12
const BOTTOM = 26

/** The range asked for in `?days=`, or 30. */
export function chartRange(raw: unknown): number {
  const n = Number(raw)
  return (CHART_RANGES as readonly number[]).includes(n) ? n : 30
}

/** Bytes as a short text for an axis or a tooltip: 0, 340 KB, 12 MB, 1.4 GB. */
export function shortBytes(bytes: number): string {
  if (bytes <= 0) return '0'
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`
  return `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 2 : 1)} GB`
}

/** A round number at or above [n], so the top grid line has a clean label. */
function niceTop(n: number): number {
  if (n <= 0) return 1024 ** 2
  const unit = n < 1024 ** 2 ? 1024 : n < 1024 ** 3 ? 1024 ** 2 : 1024 ** 3
  const v = n / unit
  const pow = 10 ** Math.floor(Math.log10(v))
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow >= v) ?? 10
  return step * pow * unit
}

/** Reads the JSON a helper row keeps in `traffic_days` into day → bytes of [field]. */
export function daysFromJson(json: string | null, field: string): Map<string, number> | null {
  if (!json) return null
  try {
    const rows = JSON.parse(json)
    if (!Array.isArray(rows)) return null
    const out = new Map<string, number>()
    for (const r of rows) {
      if (typeof r?.day === 'string') out.set(r.day, Number(r[field]) || 0)
    }
    return out
  } catch {
    return null
  }
}

/** Everything the view needs to draw the chart for the last [range] days (UTC, like the helpers count). */
export function buildTrafficChart(series: TrafficSeries[], range: number) {
  const today = DateTime.utc().startOf('day')
  const dayKeys: string[] = []
  for (let i = range - 1; i >= 0; i--) dayKeys.push(today.minus({ days: i }).toFormat('yyyy-LL-dd'))

  const values = series.map((s) => dayKeys.map((d) => s.days.get(d) ?? 0))
  const top = niceTop(Math.max(0, ...values.flat()))
  const x = (i: number) => LEFT + (dayKeys.length === 1 ? 0 : (i / (dayKeys.length - 1)) * (W - LEFT - RIGHT))
  const y = (v: number) => TOP + (1 - v / top) * (H - TOP - BOTTOM)
  const r1 = (n: number) => Math.round(n * 10) / 10

  const lines = series.map((s, si) => ({
    name: s.name,
    color: COLORS[si % COLORS.length],
    total: shortBytes(values[si].reduce((a, b) => a + b, 0)),
    path: values[si].map((v, i) => `${i === 0 ? 'M' : 'L'}${r1(x(i))},${r1(y(v))}`).join(' '),
    dots: values[si].map((v, i) => ({ x: r1(x(i)), y: r1(y(v)), label: `${s.name} · ${dayKeys[i]} · ${shortBytes(v)}` })),
  }))

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ y: r1(y(top * f)), label: shortBytes(top * f) }))
  const every = range <= 7 ? 1 : range <= 30 ? 5 : 15
  const xTicks = dayKeys
    .map((d, i) => ({ x: r1(x(i)), label: d.slice(5), i }))
    .filter((t) => (dayKeys.length - 1 - t.i) % every === 0)

  return {
    width: W,
    height: H,
    left: LEFT,
    right: W - RIGHT,
    bottom: H - BOTTOM,
    range,
    ranges: CHART_RANGES,
    lines,
    yTicks,
    xTicks,
    empty: values.flat().every((v) => v === 0),
  }
}
