/**
 * @file The spend-target progress math: pace, projection and status for a
 * target as of a day. Amounts are paise. The projection runs from the day
 * after the account's data ends (spend after it is unknown, not zero); the
 * recent pace divides by the recent window's real length.
 */
import { describe, expect, it } from 'vite-plus/test'
import { computeTargetProgress, recentWindow } from '@/services/finance/spend-target.service'

const base = {
  amountMinor: 100_000_000,
  startsOn: '2027-01-01',
  endsOn: '2027-12-31',
  today: '2027-08-31',
  dataThrough: '2027-08-30' as string | null,
  spentMinor: 40_000_000,
  recentMinor: 24_000_000,
}

/** A full 90-day window, in months. */
const FULL_WINDOW_MONTHS = 90 / 30.44

describe('recentWindow', () => {
  it('is the 90 days ending at dataThrough, clipped to the period', () => {
    expect(recentWindow('2027-01-01', '2027-12-31', '2027-08-30')).toEqual({
      from: '2027-06-02',
      to: '2027-08-30',
    })
    expect(recentWindow('2027-01-01', '2027-12-31', '2027-02-15')).toEqual({
      from: '2027-01-01',
      to: '2027-02-15',
    })
    expect(recentWindow('2027-01-01', '2027-12-31', '2028-01-20')).toEqual({
      from: '2027-10-03',
      to: '2027-12-31',
    })
  })

  it('is empty without data in the period', () => {
    expect(recentWindow('2027-01-01', '2027-12-31', null)).toBeNull()
    expect(recentWindow('2027-01-01', '2027-12-31', '2026-12-31')).toBeNull()
  })
})

describe('computeTargetProgress', () => {
  it('behind_when_projection_short', () => {
    const result = computeTargetProgress(base)
    const recent = Math.round(24_000_000 / FULL_WINDOW_MONTHS)

    expect(result.status).toBe('behind')
    expect(result.hasPeriodData).toBe(true)
    expect(result.awaitingFinalStatement).toBe(false)
    expect(result.monthsLeft).toBeCloseTo(123 / 30.44, 6)
    expect(result.remainingMinor).toBe(60_000_000)
    expect(result.requiredMonthlyMinor).toBe(Math.ceil(60_000_000 / (123 / 30.44)))
    expect(result.recentMonthlyMinor).toBe(recent)
    expect(result.recentMonthlyMinor).toBe(8_117_333)
    expect(result.projectedMinor).toBe(Math.round(40_000_000 + recent * (123 / 30.44)))
    expect(result.pct).toBe(40)
  })

  it('on_track_when_projection_reaches', () => {
    const result = computeTargetProgress({ ...base, recentMinor: 60_000_000 })

    expect(result.status).toBe('on_track')
    expect(result.projectedMinor).toBeGreaterThanOrEqual(100_000_000)
  })

  it('reached_wins', () => {
    const result = computeTargetProgress({
      ...base,
      spentMinor: 100_000_000,
      today: '2028-02-01',
      dataThrough: '2027-12-31',
    })

    expect(result.status).toBe('reached')
    expect(result.requiredMonthlyMinor).toBeNull()
    expect(result.remainingMinor).toBe(0)
    expect(result.pct).toBe(100)
    expect(result.awaitingFinalStatement).toBe(false)
  })

  it('not_started', () => {
    const result = computeTargetProgress({
      ...base,
      today: '2026-12-15',
      dataThrough: '2026-11-30',
      spentMinor: 0,
      recentMinor: 0,
    })

    expect(result.status).toBe('not_started')
    expect(result.monthsLeft).toBeCloseTo(365 / 30.44, 6)
    expect(result.hasPeriodData).toBe(false)
  })

  it('ended_short', () => {
    const result = computeTargetProgress({
      ...base,
      today: '2028-01-02',
      dataThrough: '2027-12-31',
    })

    expect(result.status).toBe('ended_short')
    expect(result.awaitingFinalStatement).toBe(false)
    expect(result.monthsLeft).toBe(0)
    expect(result.requiredMonthlyMinor).toBeNull()
    expect(result.projectedMinor).toBe(40_000_000)
  })

  it('ended_short_waiting_for_the_last_statement', () => {
    const result = computeTargetProgress({
      ...base,
      today: '2028-01-02',
      dataThrough: '2027-12-20',
    })
    const recent = Math.round(24_000_000 / FULL_WINDOW_MONTHS)

    expect(result.status).toBe('ended_short')
    expect(result.awaitingFinalStatement).toBe(true)
    // 21 to 31 December is still unknown: projected at the recent pace.
    expect(result.projectedMinor).toBe(Math.round(40_000_000 + recent * (11 / 30.44)))
  })

  it('months_left_floor_is_one', () => {
    const result = computeTargetProgress({
      ...base,
      today: '2027-12-27',
      dataThrough: '2027-12-26',
    })

    expect(result.monthsLeft).toBe(1)
    expect(result.requiredMonthlyMinor).toBe(60_000_000)
  })

  it('stale_data_through_projects_from_the_data', () => {
    // Data ends 31 May; June to 31 August is unknown, not ₹0 a month.
    const result = computeTargetProgress({
      ...base,
      dataThrough: '2027-05-31',
      recentMinor: 27_000_000,
    })
    const recent = Math.round(27_000_000 / FULL_WINDOW_MONTHS)

    expect(result.projectedMinor).toBe(Math.round(40_000_000 + recent * (214 / 30.44)))
    expect(result.status).toBe('on_track')
    // Needs and months left stay counted from today for display.
    expect(result.monthsLeft).toBeCloseTo(123 / 30.44, 6)
    expect(result.requiredMonthlyMinor).toBe(Math.ceil(60_000_000 / (123 / 30.44)))
  })

  it('data_through_null_has_no_pace', () => {
    const result = computeTargetProgress({ ...base, dataThrough: null, recentMinor: 0 })

    expect(result.hasPeriodData).toBe(false)
    expect(result.recentMonthlyMinor).toBe(0)
    expect(result.projectedMinor).toBe(40_000_000)
  })

  it('data_through_before_start_has_no_pace', () => {
    const result = computeTargetProgress({
      ...base,
      dataThrough: '2026-12-31',
      spentMinor: 0,
      recentMinor: 5_000_000,
    })

    expect(result.hasPeriodData).toBe(false)
    expect(result.recentMonthlyMinor).toBe(0)
    expect(result.projectedMinor).toBe(0)
    expect(result.status).toBe('behind')
  })

  it('young_window_divides_by_its_own_length', () => {
    // 1 January to 15 February: 46 days.
    const result = computeTargetProgress({
      ...base,
      today: '2027-02-20',
      dataThrough: '2027-02-15',
      spentMinor: 15_000_000,
      recentMinor: 15_000_000,
    })

    expect(result.recentMonthlyMinor).toBe(Math.round(15_000_000 / (46 / 30.44)))
    expect(result.recentMonthlyMinor).toBeGreaterThan(15_000_000 / 3)
  })

  it('window_under_a_month_divides_by_one', () => {
    const result = computeTargetProgress({
      ...base,
      today: '2027-01-25',
      dataThrough: '2027-01-20',
      spentMinor: 3_000_000,
      recentMinor: 3_000_000,
    })

    expect(result.recentMonthlyMinor).toBe(3_000_000)
  })

  it('on_track_iff_projection_reaches', () => {
    for (const recentMinor of [0, 10_000_000, 30_000_000, 60_000_000]) {
      for (const dataThrough of ['2027-08-30', '2027-05-31', null]) {
        const result = computeTargetProgress({ ...base, recentMinor, dataThrough })
        expect(result.status === 'on_track').toBe(result.projectedMinor >= base.amountMinor)
      }
    }
  })
})
