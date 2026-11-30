/**
 * @file The days an expected item (rent, an EMI, a salary, a renewal) falls
 * on. Pure calendar arithmetic on `YYYY-MM-DD` days, so a day means the same
 * in every time zone: the caller decides which "today" to pass.
 */

/**
 * When an expected item recurs. A `day` past the month's end falls on the
 * month's last day.
 */
export type ExpectedItemSchedule =
  | { kind: 'monthly'; day: number }
  | { kind: 'every_n_months'; n: number; day: number }
  | { kind: 'yearly'; month: number; day: number }
  | { kind: 'once'; on: string }

/**
 * What `occurrences` reads of an item.
 */
export interface ScheduledItem {
  schedule: ExpectedItemSchedule
  startsOn: string
  endsOn: string | null
}

/**
 * How far ahead `nextOccurrence` looks for a recurring item: longer than the
 * longest gap between two occurrences (one year).
 */
const NEXT_LOOKAHEAD_DAYS = 400

const DAY_MS = 86_400_000

/**
 * The days in a month.
 * @param year - The year.
 * @param month - The month, 1 to 12.
 * @returns 28 to 31.
 */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * A day as text.
 * @param year - The year.
 * @param month - The month, 1 to 12.
 * @param day - The day of the month.
 * @returns `YYYY-MM-DD`.
 */
function dayText(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * The year and month of a day.
 * @param value - `YYYY-MM-DD`.
 * @returns The year and the month (1 to 12).
 */
function yearMonth(value: string): { year: number; month: number } {
  return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)) }
}

/**
 * A day some days later.
 * @param value - `YYYY-MM-DD`.
 * @param days - The days to add.
 * @returns `YYYY-MM-DD`.
 */
export function addDays(value: string, days: number): string {
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/**
 * The days an item falls on within a window, counting only days from its start
 * to its end. Pure.
 * @param item - The schedule, the first day it may fall on and the last, if any.
 * @param from - The window's first day, `YYYY-MM-DD`.
 * @param to - The window's last day, `YYYY-MM-DD`, included.
 * @returns The days in ascending order; empty when the window is reversed.
 */
export function occurrences(item: ScheduledItem, from: string, to: string): string[] {
  const first = from > item.startsOn ? from : item.startsOn
  const last = item.endsOn !== null && item.endsOn < to ? item.endsOn : to
  if (first > last) return []
  const { schedule } = item
  if (schedule.kind === 'once') {
    return schedule.on >= first && schedule.on <= last ? [schedule.on] : []
  }
  const end = yearMonth(last)
  const anchor = yearMonth(item.startsOn)
  const days: string[] = []
  let { year, month } = yearMonth(first)
  while (year < end.year || (year === end.year && month <= end.month)) {
    const monthsFromAnchor = (year - anchor.year) * 12 + (month - anchor.month)
    const isDue =
      schedule.kind === 'monthly' ||
      (schedule.kind === 'yearly' && month === schedule.month) ||
      (schedule.kind === 'every_n_months' && monthsFromAnchor % schedule.n === 0)
    if (isDue) {
      const text = dayText(year, month, Math.min(schedule.day, daysInMonth(year, month)))
      if (text >= first && text <= last) days.push(text)
    }
    year += month === 12 ? 1 : 0
    month = month === 12 ? 1 : month + 1
  }
  return days
}

/**
 * The first day an item falls on, on or after a day. Pure.
 * @param item - The schedule and its bounds.
 * @param from - The day to look from, `YYYY-MM-DD`; usually today.
 * @returns The day, or null when the item never falls on one again.
 */
export function nextOccurrence(item: ScheduledItem, from: string): string | null {
  const begin = from > item.startsOn ? from : item.startsOn
  if (item.schedule.kind === 'once') return occurrences(item, begin, item.schedule.on)[0] ?? null
  return occurrences(item, begin, addDays(begin, NEXT_LOOKAHEAD_DAYS))[0] ?? null
}
