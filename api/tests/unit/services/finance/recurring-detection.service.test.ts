/**
 * @file Recurring detection's pure rules: a monthly pattern (gaps of 25 to 35
 * days, amounts within 15% of the median, three lines in 120 days or four in
 * the year), a yearly one (two lines 350 to 380 days apart, within 25%), the
 * day of month taken from the most common day, and no suggestion otherwise.
 * Amounts are synthetic paise.
 */
import { describe, expect, it } from 'vite-plus/test'
import { detectPatterns, type DetectionLine } from '@/services/finance/recurring-detection.service'

const TODAY = '2027-06-20'

/**
 * A line of one merchant.
 * @param postedOn - The day.
 * @param amountMinor - The amount.
 * @param overrides - Fields to change.
 * @returns The line.
 */
function line(
  postedOn: string,
  amountMinor: number,
  overrides: Partial<DetectionLine> = {}
): DetectionLine {
  return {
    accountId: 'account-a',
    direction: 'outflow',
    merchant: 'TEST RENT',
    postedOn,
    amountMinor,
    categoryId: null,
    ...overrides,
  }
}

describe('detectPatterns', () => {
  it('monthly_rent', () => {
    const lines = [
      line('2027-01-05', 2_500_000),
      line('2027-02-04', 2_500_000),
      line('2027-03-07', 2_500_000),
      line('2027-04-05', 2_500_000),
      line('2027-05-06', 2_500_000),
      line('2027-06-05', 2_500_000),
    ]

    expect(detectPatterns(lines, TODAY)).toEqual([
      {
        accountId: 'account-a',
        direction: 'outflow',
        merchant: 'TEST RENT',
        schedule: { kind: 'monthly', day: 5 },
        amountMinor: 2_500_000,
        startsOn: '2027-06-06',
        categoryId: null,
      },
    ])
  })

  it('salary_inflow', () => {
    const lines = ['2027-03-31', '2027-04-30', '2027-05-31'].map((day) =>
      line(day, 8_000_000, { direction: 'inflow', merchant: 'FAKESHOP PAYROLL', categoryId: 'c1' })
    )

    expect(detectPatterns(lines, TODAY)).toEqual([
      {
        accountId: 'account-a',
        direction: 'inflow',
        merchant: 'FAKESHOP PAYROLL',
        schedule: { kind: 'monthly', day: 31 },
        amountMinor: 8_000_000,
        startsOn: '2027-06-01',
        categoryId: 'c1',
      },
    ])
  })

  it('amount_drift_within_15pct_ok', () => {
    const lines = [
      line('2027-03-05', 1_000_000),
      line('2027-04-05', 1_140_000),
      line('2027-05-05', 1_000_000),
    ]
    const drifted = [
      line('2027-03-05', 1_000_000),
      line('2027-04-05', 1_200_000),
      line('2027-05-05', 1_000_000),
    ]

    expect(detectPatterns(lines, TODAY)).toHaveLength(1)
    expect(detectPatterns(lines, TODAY)[0]?.amountMinor).toBe(1_000_000)
    expect(detectPatterns(drifted, TODAY)).toEqual([])
  })

  it('irregular_gaps_rejected', () => {
    const lines = [
      line('2027-03-05', 1_000_000),
      line('2027-03-20', 1_000_000),
      line('2027-05-05', 1_000_000),
      line('2027-05-25', 1_000_000),
    ]

    expect(detectPatterns(lines, TODAY)).toEqual([])
  })

  it('two_only_rejected', () => {
    const lines = [line('2027-04-05', 1_000_000), line('2027-05-05', 1_000_000)]

    expect(detectPatterns(lines, TODAY)).toEqual([])
  })

  it('four_in_the_year_is_enough', () => {
    const lines = ['2026-09-05', '2026-10-05', '2026-11-04', '2026-12-05'].map((day) =>
      line(day, 1_000_000)
    )

    expect(detectPatterns(lines, TODAY)).toHaveLength(1)
    expect(detectPatterns(lines.slice(1), TODAY)).toEqual([])
  })

  it('uses_the_median_of_the_last_three', () => {
    const lines = [
      line('2027-02-05', 900_000),
      line('2027-03-05', 1_000_000),
      line('2027-04-05', 1_050_000),
      line('2027-05-05', 1_100_000),
    ]

    expect(detectPatterns(lines, TODAY)[0]?.amountMinor).toBe(1_050_000)
  })

  it('yearly_insurance', () => {
    const lines = [
      line('2026-06-20', 1_800_000, { merchant: 'TEST INSURANCE' }),
      line('2027-06-19', 2_000_000, { merchant: 'TEST INSURANCE' }),
    ]
    const tooFar = [
      line('2026-06-20', 1_000_000, { merchant: 'TEST INSURANCE' }),
      line('2027-06-19', 2_000_000, { merchant: 'TEST INSURANCE' }),
    ]
    const tooClose = [
      line('2026-08-30', 1_800_000, { merchant: 'TEST INSURANCE' }),
      line('2027-06-19', 1_800_000, { merchant: 'TEST INSURANCE' }),
    ]

    expect(detectPatterns(lines, TODAY)).toEqual([
      {
        accountId: 'account-a',
        direction: 'outflow',
        merchant: 'TEST INSURANCE',
        schedule: { kind: 'yearly', month: 6, day: 19 },
        amountMinor: 2_000_000,
        startsOn: '2027-06-20',
        categoryId: null,
      },
    ])
    expect(detectPatterns(tooFar, TODAY)).toEqual([])
    expect(detectPatterns(tooClose, TODAY)).toEqual([])
  })

  it('tie_day_latest', () => {
    const lines = [
      line('2027-01-05', 1_000_000),
      line('2027-02-05', 1_000_000),
      line('2027-03-06', 1_000_000),
      line('2027-04-06', 1_000_000),
    ]

    expect(detectPatterns(lines, TODAY)[0]?.schedule).toEqual({ kind: 'monthly', day: 6 })
  })

  it('groups_by_account_direction_and_merchant', () => {
    const rent = ['2027-03-05', '2027-04-05', '2027-05-05'].map((day) => line(day, 1_000_000))
    const other = rent.map((row) => ({ ...row, accountId: 'account-b' }))
    const refund = rent.map((row) => ({ ...row, direction: 'inflow' as const }))
    const mixed = [rent[0]!, other[1]!, refund[2]!]

    expect(detectPatterns([...rent, ...other, ...refund], TODAY)).toHaveLength(3)
    expect(detectPatterns(mixed, TODAY)).toEqual([])
  })

  it('takes_the_most_common_category', () => {
    const lines = [
      line('2027-03-05', 1_000_000, { categoryId: 'c1' }),
      line('2027-04-05', 1_000_000, { categoryId: 'c2' }),
      line('2027-05-05', 1_000_000, { categoryId: 'c2' }),
    ]

    expect(detectPatterns(lines, TODAY)[0]?.categoryId).toBe('c2')
  })

  it('ignores_lines_older_than_a_year', () => {
    const lines = [
      line('2026-04-05', 1_000_000),
      line('2026-05-05', 1_000_000),
      line('2026-06-05', 1_000_000),
    ]

    expect(detectPatterns(lines, TODAY)).toEqual([])
  })

  it('yearly_pair_367_days_apart_is_suggested', () => {
    const lines = [
      line('2026-06-15', 1_800_000, { merchant: 'TEST INSURANCE' }),
      line('2027-06-17', 1_800_000, { merchant: 'TEST INSURANCE' }),
    ]

    expect(detectPatterns(lines, TODAY)[0]?.schedule).toEqual({
      kind: 'yearly',
      month: 6,
      day: 17,
    })
  })

  it('stale_monthly_pattern_not_suggested', () => {
    const stopped = ['2026-11-05', '2026-12-05', '2027-01-05', '2027-02-05'].map((day) =>
      line(day, 1_000_000)
    )
    const live = line('2027-06-10', 300_000, { merchant: 'FAKESHOP' })

    expect(detectPatterns([...stopped, live], TODAY)).toEqual([])
  })

  it('statement_lag_still_suggests_a_live_pattern', () => {
    const lagged = ['2027-01-05', '2027-02-05', '2027-03-05', '2027-04-05'].map((day) =>
      line(day, 1_000_000)
    )
    const other = line('2027-05-20', 300_000, { merchant: 'FAKESHOP' })

    const patterns = detectPatterns([...lagged, other], '2027-06-20')

    expect(patterns).toHaveLength(1)
    expect(patterns[0]?.startsOn).toBe('2027-04-06')
  })

  it('starts_on_is_the_day_after_the_latest_line', () => {
    const lines = ['2027-01-05', '2027-02-05', '2027-03-05', '2027-04-05'].map((day) =>
      line(day, 1_000_000)
    )

    // Not floored at today: the occurrences between the last statement and today still count.
    expect(detectPatterns(lines, '2027-06-20')[0]?.startsOn).toBe('2027-04-06')
    expect(detectPatterns(lines, '2027-05-01')[0]?.startsOn).toBe('2027-04-06')
  })

  it('a_later_line_of_any_kind_makes_a_stopped_pattern_stale', () => {
    const stopped = ['2026-11-05', '2026-12-05', '2027-01-05', '2027-02-05'].map((day) =>
      line(day, 1_000_000)
    )
    const latest = new Map([['account-a', '2027-06-10']])

    expect(detectPatterns(stopped, TODAY, latest)).toEqual([])
    expect(detectPatterns(stopped, TODAY, new Map([['account-a', '2027-03-01']]))).toHaveLength(1)
  })
})
