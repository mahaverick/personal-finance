import { describe, expect, it } from 'vite-plus/test'
import {
  eventAmount,
  eventName,
  scheduleLabel,
  seriesFor,
  signedInr,
  warningText,
} from '@/lib/finance-forecast'
import { FINANCE_FORECAST } from '@/tests/fixtures/finance'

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
    ).toBe('Salary account goes below zero on 20 Jan 2027 (−₹1,000.00) — move money before then.')
  })
})
