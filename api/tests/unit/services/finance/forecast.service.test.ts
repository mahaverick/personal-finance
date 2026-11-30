/**
 * @file The pure forecast maths: a daily balance from the last known one,
 * inflows before outflows on a day, an everyday-spending amount from the day
 * after the start, the lowest point, and warnings for a balance below zero and
 * a card bill the account cannot cover. Amounts are synthetic paise.
 */
import { describe, expect, it } from 'vite-plus/test'
import { projectAccount, type ForecastEventInput } from '@/services/finance/forecast.service'

/**
 * An event on a day.
 * @param on - The day.
 * @param direction - In or out.
 * @param amountMinor - The amount.
 * @param extra - Any other fields.
 * @returns The event.
 */
function event(
  on: string,
  direction: 'inflow' | 'outflow',
  amountMinor: number,
  extra: Partial<ForecastEventInput> = {}
): ForecastEventInput {
  return {
    on,
    kind: 'expected',
    name: direction === 'inflow' ? 'Salary' : 'TEST RENT',
    itemId: null,
    cardAccountId: null,
    direction,
    amountMinor,
    ...extra,
  }
}

const BASE = {
  startOn: '2027-01-10',
  startBalanceMinor: 1_000_000,
  endOn: '2027-01-15',
  everydayDailyMinor: 0,
  includeEveryday: true,
} as const

describe('projectAccount', () => {
  it('applies_inflow_before_outflow', () => {
    const forecast = projectAccount({
      ...BASE,
      events: [event('2027-01-12', 'outflow', 1_500_000), event('2027-01-12', 'inflow', 1_000_000)],
    })

    expect(forecast.events.map((row) => [row.direction, row.balanceAfterMinor])).toEqual([
      ['inflow', 2_000_000],
      ['outflow', 500_000],
    ])
    expect(forecast.warnings).toEqual([])
    expect(forecast.days.map((row) => row.balanceMinor)).toEqual([
      1_000_000, 1_000_000, 500_000, 500_000, 500_000, 500_000,
    ])
    expect(forecast.days[0]?.on).toBe('2027-01-10')
    expect(forecast.days.at(-1)?.on).toBe('2027-01-15')
    expect(forecast.endMinor).toBe(500_000)
  })

  it('everyday_series_and_toggle', () => {
    const input = {
      ...BASE,
      everydayDailyMinor: 100_000,
      events: [event('2027-01-11', 'outflow', 200_000)],
    }

    const withEveryday = projectAccount(input)
    const without = projectAccount({ ...input, includeEveryday: false })

    // Day 0 is the known balance; everyday spending starts the day after.
    expect(withEveryday.days.map((row) => row.balanceMinor)).toEqual([
      1_000_000, 700_000, 600_000, 500_000, 400_000, 300_000,
    ])
    expect(withEveryday.days.map((row) => row.balanceWithoutEverydayMinor)).toEqual([
      1_000_000, 800_000, 800_000, 800_000, 800_000, 800_000,
    ])
    // The balance right after an event is before that day's everyday amount.
    expect(withEveryday.events[0]?.balanceAfterMinor).toBe(800_000)
    expect(withEveryday.everydayDailyMinor).toBe(100_000)
    expect(withEveryday.endMinor).toBe(300_000)
    expect(withEveryday.lowestMinor).toBe(300_000)

    expect(without.days.map((row) => row.balanceMinor)).toEqual(
      without.days.map((row) => row.balanceWithoutEverydayMinor)
    )
    expect(without.endMinor).toBe(800_000)
    expect(without.lowestMinor).toBe(800_000)
    expect(without.everydayDailyMinor).toBe(100_000)
  })

  it('lowest_point', () => {
    const forecast = projectAccount({
      ...BASE,
      events: [
        event('2027-01-11', 'outflow', 400_000),
        event('2027-01-12', 'outflow', 300_000),
        event('2027-01-13', 'inflow', 900_000),
        event('2027-01-15', 'outflow', 1_200_000),
      ],
    })

    // 1,000,000 → 600,000 → 300,000 → 1,200,000 → 1,200,000 → 0
    expect(forecast.lowestMinor).toBe(0)
    expect(forecast.lowestOn).toBe('2027-01-15')
    expect(forecast.warnings).toEqual([])

    const tie = projectAccount({ ...BASE, events: [event('2027-01-12', 'outflow', 1000)] })
    expect(tie.lowestMinor).toBe(999_000)
    expect(tie.lowestOn).toBe('2027-01-12')
  })

  it('below_zero_warning_once', () => {
    const forecast = projectAccount({
      ...BASE,
      everydayDailyMinor: 50_000,
      events: [
        event('2027-01-12', 'outflow', 1_000_000),
        event('2027-01-14', 'inflow', 2_000_000),
        event('2027-01-15', 'outflow', 3_000_000),
      ],
    })

    // 1,000,000 → 950,000 → -100,000 → -150,000 → 1,800,000 → -1,250,000
    expect(forecast.warnings).toEqual([
      { kind: 'below_zero', on: '2027-01-12', amountMinor: -100_000, cardAccountId: null },
    ])
    expect(forecast.lowestMinor).toBe(-1_250_000)
    expect(forecast.lowestOn).toBe('2027-01-15')
  })

  it('card_bill_not_covered', () => {
    const cardAccountId = '00000000-0000-4000-8000-00000000000a'
    const forecast = projectAccount({
      ...BASE,
      startBalanceMinor: 3_000_000,
      events: [
        event('2027-01-11', 'outflow', 2_000_000, {
          kind: 'card_bill',
          name: 'Card A bill',
          cardAccountId,
        }),
        event('2027-01-13', 'outflow', 1_500_000, {
          kind: 'card_bill_estimate',
          name: 'Card A bill',
          cardAccountId,
        }),
        event('2027-01-14', 'inflow', 2_000_000),
      ],
    })

    // The first bill is covered (1,000,000 left); the estimate leaves -500,000.
    expect(forecast.warnings).toEqual([
      { kind: 'card_bill_not_covered', on: '2027-01-13', amountMinor: -500_000, cardAccountId },
      { kind: 'below_zero', on: '2027-01-13', amountMinor: -500_000, cardAccountId: null },
    ])
    expect(forecast.events.map((row) => row.balanceAfterMinor)).toEqual([
      1_000_000, -500_000, 1_500_000,
    ])
  })

  it('ignores_events_outside_the_series', () => {
    const forecast = projectAccount({
      ...BASE,
      events: [event('2027-01-09', 'outflow', 1), event('2027-01-16', 'outflow', 1)],
    })

    expect(forecast.events).toEqual([])
    expect(forecast.endMinor).toBe(1_000_000)
  })
})
