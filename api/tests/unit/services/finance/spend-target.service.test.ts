/**
 * @file The spend-target progress math: pace, projection and status for a
 * target as of a day. Amounts are paise.
 */
import { describe, expect, it } from 'vite-plus/test'
import { computeTargetProgress } from '@/services/finance/spend-target.service'

const base = {
  amountMinor: 100_000_000,
  startsOn: '2027-01-01',
  endsOn: '2027-12-31',
  today: '2027-08-31',
  spentMinor: 40_000_000,
  recentNinetyDayMinor: 24_000_000,
}

describe('computeTargetProgress', () => {
  it('behind_when_projection_short', () => {
    const result = computeTargetProgress(base)

    expect(result.status).toBe('behind')
    expect(result.monthsLeft).toBeCloseTo(123 / 30.44, 6)
    expect(result.remainingMinor).toBe(60_000_000)
    expect(result.requiredMonthlyMinor).toBe(Math.ceil(60_000_000 / (123 / 30.44)))
    expect(result.recentMonthlyMinor).toBe(8_000_000)
    expect(result.projectedMinor).toBe(Math.round(40_000_000 + 8_000_000 * (123 / 30.44)))
    expect(Math.abs(result.projectedMinor - 72_330_000)).toBeLessThan(50_000)
    expect(result.pct).toBe(40)
  })

  it('on_track_when_projection_reaches', () => {
    const result = computeTargetProgress({
      ...base,
      recentNinetyDayMinor: 60_000_000,
    })

    expect(result.status).toBe('on_track')
    expect(Math.abs(result.projectedMinor - 120_810_000)).toBeLessThan(50_000)
  })

  it('reached_wins', () => {
    const result = computeTargetProgress({
      ...base,
      spentMinor: 100_000_000,
      today: '2028-02-01',
    })

    expect(result.status).toBe('reached')
    expect(result.requiredMonthlyMinor).toBeNull()
    expect(result.remainingMinor).toBe(0)
    expect(result.pct).toBe(100)
  })

  it('not_started', () => {
    const result = computeTargetProgress({
      ...base,
      today: '2026-12-15',
      spentMinor: 0,
      recentNinetyDayMinor: 0,
    })

    expect(result.status).toBe('not_started')
    expect(result.monthsLeft).toBeCloseTo(365 / 30.44, 6)
  })

  it('ended_short', () => {
    const result = computeTargetProgress({ ...base, today: '2028-01-02' })

    expect(result.status).toBe('ended_short')
    expect(result.monthsLeft).toBe(0)
    expect(result.requiredMonthlyMinor).toBeNull()
    expect(result.projectedMinor).toBe(40_000_000)
  })

  it('months_left_floor_is_one', () => {
    const result = computeTargetProgress({ ...base, today: '2027-12-27' })

    expect(result.monthsLeft).toBe(1)
    expect(result.requiredMonthlyMinor).toBe(60_000_000)
  })
})
