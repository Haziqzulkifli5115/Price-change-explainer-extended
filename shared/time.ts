// Dates and times in Malaysia time (Asia/Kuala_Lumpur, UTC+8). See docs/time-zones.md.
//
// - Effective dates are CALENDAR dates in Malaysia time, kept as 'YYYY-MM-DD' strings and stored
//   in DATE columns, so no time zone can shift them.
// - "Today" is computed on the server, in Malaysia time; the browser's clock and zone are never used
//   for a rule (the pages only show what the server says).
// - A price takes effect at 00:00 Malaysia time on its effective date.
//
// Malaysia has had no daylight saving time since 1982, so the zone is a fixed +8 hours. Fixed
// arithmetic is used instead of Intl time zone data, so the result never depends on the ICU data
// installed on the machine.

export const MALAYSIA_TIME_ZONE = 'Asia/Kuala_Lumpur'
const OFFSET_MS = 8 * 60 * 60 * 1000

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** The calendar date in Malaysia at the instant `now` ('YYYY-MM-DD'). */
export function malaysiaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + OFFSET_MS).toISOString().slice(0, 10)
}

/** True for a real calendar date written 'YYYY-MM-DD' (rejects 2027-02-30). */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toISOString().slice(0, 10) === value
}

/** Adds calendar months; the day is clamped to the month's last day (2027-08-31 + 6 = 2028-02-29). */
export function addMonths(date: string, months: number): string {
  const m = ISO_DATE.exec(date)
  if (!m) throw new Error(`not a date: ${date}`)
  const y = Number(m[1])
  const monthIndex = Number(m[2]) - 1 + months
  const day = Number(m[3])
  const lastDay = new Date(Date.UTC(y, monthIndex + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, monthIndex, Math.min(day, lastDay))).toISOString().slice(0, 10)
}

/** The instant a price with this effective date takes effect: 00:00 Malaysia time. */
export function effectiveFrom(date: string): Date {
  return new Date(`${date}T00:00:00+08:00`)
}

/** 'YYYY-MM-DD' -> 'DD.MM.YYYY' (the format the company uses). */
export function formatDate(date: string | null | undefined): string {
  const m = date ? ISO_DATE.exec(date.slice(0, 10)) : null
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '—'
}

/** An instant shown in Malaysia time: 'DD.MM.YYYY HH:MM'. */
export function formatMalaysiaDateTime(instant: string | Date | null | undefined): string {
  if (!instant) return '—'
  const t = new Date(instant)
  if (Number.isNaN(t.getTime())) return '—'
  const s = new Date(t.getTime() + OFFSET_MS).toISOString()
  return `${formatDate(s.slice(0, 10))} ${s.slice(11, 16)}`
}
