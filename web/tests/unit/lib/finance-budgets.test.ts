import { describe, expect, it } from 'vite-plus/test'
import {
  adjacentMonth,
  coverageSentences,
  longMonthLabel,
  monthChoices,
  paceLabel,
  rupeesToMinor,
  minorToRupees,
  targetStatusLabel,
} from '@/lib/finance-budgets'

/** The figures `paceLabel` reads. */
function budget(over: Partial<Parameters<typeof paceLabel>[0]> = {}) {
  return { amountMinor: 600000, spentMinor: 410000, expectedByTodayMinor: 450000, ...over }
}

describe('paceLabel', () => {
  it('pace_label: over the amount says by how much, in any month', () => {
    expect(paceLabel(budget({ spentMinor: 740000 }))).toBe('Over by ₹1,400.00')
    expect(paceLabel(budget({ spentMinor: 740000, expectedByTodayMinor: null }))).toBe(
      'Over by ₹1,400.00'
    )
  })

  it('pace_label: spent past what is expected today is ahead of pace', () => {
    expect(paceLabel(budget({ spentMinor: 450001 }))).toBe('Ahead of pace')
  })

  it('pace_label: spent at or under what is expected is on pace', () => {
    expect(paceLabel(budget({ spentMinor: 450000 }))).toBe('On pace')
    expect(paceLabel(budget({ spentMinor: -5000 }))).toBe('On pace')
  })

  it('pace_label: a month with no pace says how far under it ended', () => {
    expect(paceLabel(budget({ expectedByTodayMinor: null }))).toBe('Under by ₹1,900.00')
    expect(paceLabel(budget({ expectedByTodayMinor: null, spentMinor: 600000 }))).toBe('On budget')
  })

  it('pace_label: exactly the amount in the current month is not over', () => {
    expect(paceLabel(budget({ spentMinor: 600000 }))).toBe('Ahead of pace')
  })

  it('pace_label: with statements missing, the current month says so far', () => {
    expect(paceLabel(budget({ spentMinor: 450000 }), true)).toBe('On pace so far')
    expect(paceLabel(budget({ spentMinor: 450001 }), true)).toBe('Ahead of pace so far')
    expect(paceLabel(budget({ spentMinor: 740000 }), true)).toBe('Over by ₹1,400.00')
    expect(paceLabel(budget({ expectedByTodayMinor: null }), true)).toBe('Under by ₹1,900.00')
  })
})

describe('targetStatusLabel', () => {
  it('words each status', () => {
    expect(targetStatusLabel('reached')).toBe('Reached')
    expect(targetStatusLabel('on_track')).toBe('On track')
    expect(targetStatusLabel('behind')).toBe('Behind')
    expect(targetStatusLabel('ended_short')).toBe('Ended short')
    expect(targetStatusLabel('not_started')).toBe('Not started')
  })
})

describe('rupees and paise', () => {
  it('reads typed rupees as integer paise', () => {
    expect(rupeesToMinor('6000')).toBe(600000)
    expect(rupeesToMinor('6,000.50')).toBe(600050)
    expect(rupeesToMinor(' 0.1 ')).toBe(10)
    expect(rupeesToMinor('1.239')).toBeNull()
    expect(rupeesToMinor('abc')).toBeNull()
    expect(rupeesToMinor('')).toBeNull()
  })

  it('shows paise as plain rupees for an input', () => {
    expect(minorToRupees(600000)).toBe('6000')
    expect(minorToRupees(600050)).toBe('6000.50')
  })
})

describe('months', () => {
  it('steps over a year end', () => {
    expect(adjacentMonth('2026-01', -1)).toBe('2025-12')
    expect(adjacentMonth('2026-12', 1)).toBe('2027-01')
    expect(adjacentMonth('2026-11', -1)).toBe('2026-10')
  })

  it('lists twelve months ending at the newest, and adds one outside them', () => {
    const choices = monthChoices('2026-11', '2026-11')
    expect(choices).toHaveLength(12)
    expect(choices[0]).toEqual({ value: '2026-11', label: 'Nov 2026' })
    expect(choices.at(-1)?.value).toBe('2025-12')
    expect(monthChoices('2026-11', '2024-02')).toHaveLength(13)
  })
})

describe('coverageSentences', () => {
  /** One account's coverage row. */
  const account = (accountId: string, name: string, periodEnd: string | null) => ({
    accountId,
    name,
    periodEnd,
  })

  it('groups the partly covered accounts by day, then names those with none', () => {
    expect(
      coverageSentences({
        month: '2026-11',
        dataThrough: [
          account('a', 'Card A', '2026-11-20'),
          account('b', 'Card B', '2026-11-12'),
          account('c', 'Card C', '2026-11-20'),
          account('d', 'Card D', null),
          account('e', 'Card E', '2026-10-25'),
          account('f', 'Card F', '2026-11-30'),
        ],
        partialAccountIds: ['a', 'b', 'c'],
        uncoveredAccountIds: ['d', 'e'],
        budgets: [],
      })
    ).toEqual([
      'Statements reach only 12 Nov 2026 for Card B.',
      'Statements reach only 20 Nov 2026 for Card A and Card C.',
      'No statement for November 2026 yet for Card D and Card E.',
    ])
  })

  it('says nothing when every account covers the month', () => {
    expect(
      coverageSentences({
        month: '2026-10',
        dataThrough: [account('a', 'Card A', '2026-11-20')],
        partialAccountIds: [],
        uncoveredAccountIds: [],
        budgets: [],
      })
    ).toEqual([])
  })

  it('names the month in full', () => {
    expect(longMonthLabel('2027-01')).toBe('January 2027')
    expect(longMonthLabel('nope')).toBe('nope')
  })
})
