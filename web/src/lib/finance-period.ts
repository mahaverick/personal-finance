/**
 * @file The reporting periods the finance pages offer. Bounds are calendar
 * days in the reader's own time zone, written `YYYY-MM-DD`, both inclusive.
 * The Indian financial year runs 1 April to 31 March.
 */

/** The presets, in the order the picker lists them. */
export const PERIOD_PRESETS = ['thisMonth', 'lastMonth', 'thisFy', 'lastFy'] as const

/** One of `PERIOD_PRESETS`. */
export type PeriodPreset = (typeof PERIOD_PRESETS)[number]

/** A range of days. */
export interface PeriodRange {
  from: string
  to: string
}

/** What a range is: a preset, any other range, or no range at all. */
export type PeriodKind = PeriodPreset | 'custom' | 'all'

/** A local calendar day as `YYYY-MM-DD`. Never `toISOString`, which would shift the day with the zone. */
function day(year: number, monthIndex: number, date: number): string {
  const value = new Date(year, monthIndex, date)
  const month = String(value.getMonth() + 1).padStart(2, '0')
  return `${String(value.getFullYear()).padStart(4, '0')}-${month}-${String(value.getDate()).padStart(2, '0')}`
}

/**
 * The days a preset covers.
 * @param preset - The preset.
 * @param now - The moment it is read at.
 * @returns The first and last day.
 */
export function periodRange(preset: PeriodPreset, now: Date): PeriodRange {
  const year = now.getFullYear()
  const month = now.getMonth()
  switch (preset) {
    case 'thisMonth':
      return { from: day(year, month, 1), to: day(year, month + 1, 0) }
    case 'lastMonth':
      return { from: day(year, month - 1, 1), to: day(year, month, 0) }
    case 'thisFy':
    case 'lastFy': {
      const start = (month >= 3 ? year : year - 1) - (preset === 'lastFy' ? 1 : 0)
      return { from: day(start, 3, 1), to: day(start + 1, 3, 0) }
    }
  }
}

/**
 * Which preset a range is.
 * @param from - The first day, if any.
 * @param to - The last day, if any.
 * @param now - The moment presets are read at.
 * @returns The preset, `all` for no bounds, else `custom`.
 */
export function presetFor(from: string | undefined, to: string | undefined, now: Date): PeriodKind {
  if (from === undefined && to === undefined) return 'all'
  return (
    PERIOD_PRESETS.find((preset) => {
      const range = periodRange(preset, now)
      return range.from === from && range.to === to
    }) ?? 'custom'
  )
}
