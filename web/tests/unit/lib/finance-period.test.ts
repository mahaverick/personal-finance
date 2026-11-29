import { describe, expect, it } from 'vite-plus/test'
import { periodRange, presetFor } from '@/lib/finance-period'

/** 28 November 2026, local time. */
const NOW = new Date(2026, 10, 28, 12, 0, 0)

describe('period presets', () => {
  it('compute FY bounds on 28 Nov 2026 (this FY 2026-04-01..2027-03-31)', () => {
    expect(periodRange('thisFy', NOW)).toEqual({ from: '2026-04-01', to: '2027-03-31' })
    expect(periodRange('lastFy', NOW)).toEqual({ from: '2025-04-01', to: '2026-03-31' })
  })

  it('compute this and last month', () => {
    expect(periodRange('thisMonth', NOW)).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(periodRange('lastMonth', NOW)).toEqual({ from: '2026-10-01', to: '2026-10-31' })
  })

  it('put January in the financial year that began the April before', () => {
    const january = new Date(2027, 0, 15)
    expect(periodRange('thisFy', january)).toEqual({ from: '2026-04-01', to: '2027-03-31' })
    expect(periodRange('lastMonth', january)).toEqual({ from: '2026-12-01', to: '2026-12-31' })
  })

  it('reaches the end of February in a leap year', () => {
    expect(periodRange('thisMonth', new Date(2028, 1, 3))).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    })
  })

  it('names the preset a range matches, else custom', () => {
    expect(presetFor('2026-04-01', '2027-03-31', NOW)).toBe('thisFy')
    expect(presetFor('2026-10-01', '2026-10-31', NOW)).toBe('lastMonth')
    expect(presetFor('2026-10-02', '2026-10-31', NOW)).toBe('custom')
    expect(presetFor(undefined, undefined, NOW)).toBe('all')
  })
})
