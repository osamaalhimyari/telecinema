import { DateTime } from 'luxon'

/**
 * Formats a raw query date for admin tables. MySQL returns Date objects,
 * sqlite returns strings; Lucid models give DateTime.
 */
export function formatDate(value: unknown): string {
  if (!value) return '—'
  let dt: DateTime
  if (value instanceof DateTime) dt = value
  else if (value instanceof Date) dt = DateTime.fromJSDate(value)
  else if (typeof value === 'number') dt = DateTime.fromMillis(value)
  else {
    const s = String(value)
    dt = DateTime.fromSQL(s)
    if (!dt.isValid) dt = DateTime.fromISO(s)
  }
  return dt.isValid ? dt.toFormat('yyyy-LL-dd HH:mm') : '—'
}
