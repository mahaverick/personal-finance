import { describe, expect, it } from 'vite-plus/test'
import {
  eventAmount,
  eventName,
  balanceAfter,
  everydayText,
  eventKey,
  newItemStart,
  scheduleLabel,
  seriesFor,
  signedInr,
  summaryFor,
  warningsFor,
  warningText,
} from '@/lib/finance-forecast'
import { FINANCE_FORECAST, salaryForecast } from '@/tests/fixtures/finance'
import type { AccountForecast } from '@/types/finance.types'

describe('scheduleLabel', () => {
  it('schedule_label', () => {
    expect(scheduleLabel({ kind: 'monthly', day: 5 })).toBe('monthly, 5th')
    expect(scheduleLabel({ kind: 'monthly', day: 1 })).toBe('monthly, 1st')
    expect(scheduleLabel({ kind: 'monthly', day: 22 })).toBe('monthly, 22nd')
    expect(scheduleLabel({ kind: 'monthly', day: 13 })).toBe('monthly, 13th')
    expect(scheduleLabel({ kind: 'every_n_months', n: 3, day: 3 })).toBe('every 3 months, 3rd')
    expect(scheduleLabel({ kind: 'yearly', month: 1, day: 5 })).toBe('yearly, 5 Jan')
    expect(scheduleLabel({ kind: 'once', on: '2027-02-10' })).toBe('once, 10 Feb 2027')
  })
})

describe('money with its sign in the text', () => {
  it('event_amount_sign', () => {
    expect(eventAmount({ direction: 'outflow', amountMinor: 2500000 })).toBe('−₹25,000.00')
    expect(eventAmount({ direction: 'inflow', amountMinor: 12000000 })).toBe('+₹1,20,000.00')
    expect(signedInr(-320000)).toBe('−₹3,200.00')
    expect(signedInr(9500000)).toBe('₹95,000.00')
    expect(signedInr(0)).toBe('₹0.00')
  })

  it('marks an estimated card bill', () => {
    expect(eventName({ kind: 'card_bill_estimate', name: 'Card A bill' })).toBe(
      'Card A bill (estimated)'
    )
    expect(eventName({ kind: 'card_bill', name: 'Card A bill' })).toBe('Card A bill')
    expect(eventName({ kind: 'expected', name: 'Rent' })).toBe('Rent')
  })
})

describe('seriesFor', () => {
  const account = FINANCE_FORECAST.accounts[0]!

  it('splits the stretch before today from the rest and shares today', () => {
    const rows = seriesFor(account, FINANCE_FORECAST.today, true)
    expect(rows[0]).toMatchObject({ on: '2026-11-20', estimated: 12000000, projected: null })
    const today = rows.find((row) => row.on === '2026-11-30')!
    expect(today.estimated).not.toBeNull()
    expect(today.projected).toBe(today.estimated)
    expect(rows.at(-1)).toMatchObject({ estimated: null })
  })

  it('reads the series without everyday spending when asked', () => {
    const withEveryday = seriesFor(account, FINANCE_FORECAST.today, true).at(-1)!
    const without = seriesFor(account, FINANCE_FORECAST.today, false).at(-1)!
    expect(without.projected!).toBeGreaterThan(withEveryday.projected!)
  })
})

describe('warningText', () => {
  it('names the card bill, its date and what it leaves', () => {
    const account = FINANCE_FORECAST.accounts[0]!
    expect(warningText(account.warnings[0]!, account)).toBe(
      'Shopping card bill (estimated, ₹42,000.00, due 5 Jan 2027) leaves −₹37,000.00 in Salary account — move money before then.'
    )
    expect(
      warningText(
        { kind: 'below_zero', on: '2027-01-20', amountMinor: -100000, cardAccountId: null },
        account
      )
    ).toBe(
      'Salary account goes below zero around 20 Jan 2027 (−₹1,000.00) — move money before then.'
    )
  })
})

/**
 * A hand-written account, worked out on paper and not by the arithmetic that
 * builds the fixture. Everyday spending is 10,000 paise a day; the start is
 * 100,000 on 1 Jan; rent of 50,000 falls on 3 Jan and a card bill of 70,000
 * on 4 Jan. With everyday spending the days close at 100,000, 90,000, 30,000,
 * -50,000, -60,000; without it at 100,000, 100,000, 50,000, -20,000, -20,000.
 */
const HAND: AccountForecast = {
  accountId: 'a',
  name: 'Hand account',
  startBalanceMinor: 100000,
  startOn: '2026-01-01',
  lowestMinor: -60000,
  lowestOn: '2026-01-05',
  endMinor: -60000,
  everydayDailyMinor: 10000,
  everydayMonths: 3,
  days: [
    { on: '2026-01-01', balanceMinor: 100000, balanceWithoutEverydayMinor: 100000 },
    { on: '2026-01-02', balanceMinor: 90000, balanceWithoutEverydayMinor: 100000 },
    { on: '2026-01-03', balanceMinor: 30000, balanceWithoutEverydayMinor: 50000 },
    { on: '2026-01-04', balanceMinor: -50000, balanceWithoutEverydayMinor: -20000 },
    { on: '2026-01-05', balanceMinor: -60000, balanceWithoutEverydayMinor: -20000 },
  ],
  events: [
    {
      on: '2026-01-03',
      kind: 'expected',
      name: 'Rent',
      itemId: 'i1',
      cardAccountId: null,
      direction: 'outflow',
      amountMinor: 50000,
      balanceAfterMinor: 40000,
    },
    {
      on: '2026-01-04',
      kind: 'card_bill',
      name: 'Card bill',
      itemId: null,
      cardAccountId: 'c1',
      direction: 'outflow',
      amountMinor: 70000,
      balanceAfterMinor: -40000,
    },
  ],
  warnings: [],
}

describe('balanceAfter, worked by hand', () => {
  it('is the API figure with everyday spending, and puts back what was taken off without it', () => {
    // Rent day 3: after day 2's everyday the account held 90000; 90000 - 50000 = 40000.
    expect(balanceAfter(HAND, HAND.events[0]!, true)).toBe(40000)
    // Without everyday spending: 100000 - 50000 = 50000.
    expect(balanceAfter(HAND, HAND.events[0]!, false)).toBe(50000)
    // Bill day 4 without it: 100000 - 50000 - 70000 = -20000.
    expect(balanceAfter(HAND, HAND.events[1]!, false)).toBe(-20000)
  })
})

describe('summaryFor without everyday spending', () => {
  it('reads the lowest and end from the series without it', () => {
    expect(summaryFor(HAND, false)).toEqual({
      startMinor: 100000,
      lowestMinor: -20000,
      lowestOn: '2026-01-04',
      endMinor: -20000,
    })
    expect(summaryFor(HAND, true).lowestMinor).toBe(-60000)
  })
})

describe('warningsFor', () => {
  it('warns of the first day below zero and of each card bill that leaves less than zero', () => {
    expect(warningsFor(HAND, true, '2026-01-01')).toEqual([
      { kind: 'below_zero', on: '2026-01-04', amountMinor: -50000, cardAccountId: null },
      { kind: 'card_bill_not_covered', on: '2026-01-04', amountMinor: -40000, cardAccountId: 'c1' },
    ])
  })

  it('judges the series being shown: without everyday spending the bill still leaves -20000', () => {
    expect(warningsFor(HAND, false, '2026-01-01')).toEqual([
      { kind: 'below_zero', on: '2026-01-04', amountMinor: -20000, cardAccountId: null },
      { kind: 'card_bill_not_covered', on: '2026-01-04', amountMinor: -20000, cardAccountId: 'c1' },
    ])
  })

  it('has none for an account that stays above zero in the shown series', () => {
    const fixture = FINANCE_FORECAST.accounts[0]!
    expect(warningsFor(fixture, false, FINANCE_FORECAST.today)).toEqual([])
    expect(
      warningsFor(fixture, true, FINANCE_FORECAST.today).map((warning) => warning.kind)
    ).toEqual(['below_zero', 'card_bill_not_covered'])
  })

  it('warns of the zero crossing before a later bill, on its own day', () => {
    // 4,000 a day: 95,000 after rent is gone by day 24 (14 Dec), well before the 5 Jan bill.
    const heavy = salaryForecast(400000)
    const [zero, bill] = warningsFor(heavy, true, FINANCE_FORECAST.today)
    expect(zero).toMatchObject({ kind: 'below_zero', on: '2026-12-14' })
    expect(bill).toMatchObject({ kind: 'card_bill_not_covered', on: '2027-01-05' })
  })
})

describe('warningsFor from today, as the alert reads it', () => {
  it('warns of a shortfall still there today, and not of a bill already past', () => {
    // Today is 5 Jan: the bill of 4 Jan is behind; the balance is still below zero.
    expect(warningsFor(HAND, true, '2026-01-05')).toEqual([
      { kind: 'below_zero', on: '2026-01-05', amountMinor: -60000, cardAccountId: null },
    ])
  })

  it('words a dip only before today as a past note', () => {
    // Below zero on 2 Jan, back above from 3 Jan; today is 4 Jan.
    const recovered: AccountForecast = {
      ...HAND,
      days: [
        { on: '2026-01-01', balanceMinor: 100000, balanceWithoutEverydayMinor: 100000 },
        { on: '2026-01-02', balanceMinor: -10000, balanceWithoutEverydayMinor: 10000 },
        { on: '2026-01-03', balanceMinor: 50000, balanceWithoutEverydayMinor: 80000 },
        { on: '2026-01-04', balanceMinor: 40000, balanceWithoutEverydayMinor: 80000 },
      ],
      events: [],
    }
    const warnings = warningsFor(recovered, true, '2026-01-04')
    expect(warnings).toEqual([
      { kind: 'was_below_zero', on: '2026-01-02', amountMinor: -10000, cardAccountId: null },
    ])
    expect(warningText(warnings[0]!, recovered)).toBe(
      'Hand account was likely below zero around 2 Jan 2026 (−₹100.00) — not yet in any statement.'
    )
    // Without everyday spending it never dipped.
    expect(warningsFor(recovered, false, '2026-01-04')).toEqual([])
  })
})

describe('everydayText', () => {
  it('says how many months the average stands on', () => {
    const account = { ...HAND, everydayMonths: 3 }
    expect(everydayText(account, true)).toBe(
      'Everyday spending of about ₹100.00 a day is included, worked out from the three months before your last statement.'
    )
    expect(everydayText({ ...account, everydayMonths: 1 }, true)).toBe(
      'Everyday spending of about ₹100.00 a day is included, based on 1 month of statements: the three months before your last statement are not all uploaded.'
    )
    expect(everydayText({ ...account, everydayMonths: 2 }, true)).toMatch(
      /based on 2 months of statements/
    )
    expect(everydayText({ ...account, everydayMonths: 0, everydayDailyMinor: 0 }, true)).toBe(
      'No everyday spending is included: there are no statements for the three months before your last statement, so these balances are likely higher than they will be.'
    )
    expect(everydayText(account, false)).toBe(
      'Everyday spending is not included, so these balances are higher than they are likely to be.'
    )
  })
})

describe('newItemStart', () => {
  it("is the account's balance date, or the first of last month", () => {
    expect(newItemStart('2026-11-30', '2026-11-20')).toBe('2026-11-20')
    expect(newItemStart('2026-11-30', undefined)).toBe('2026-10-01')
    expect(newItemStart('2027-01-15', undefined)).toBe('2026-12-01')
  })
})

describe('eventKey', () => {
  it('differs for two same-named events on one day', () => {
    const rent = HAND.events[0]!
    expect(eventKey(rent, 0)).not.toBe(eventKey(rent, 1))
  })
})
