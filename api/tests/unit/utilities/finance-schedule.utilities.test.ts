/**
 * @file The days an expected item falls on inside a window: monthly days that
 * clamp to a short month, every-n-months anchored on the start, yearly and
 * one-off days, all held inside the item's own start and end.
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  nextOccurrence,
  occurrences,
  type ScheduledItem,
} from '@/utilities/finance-schedule.utilities'

describe('occurrences', () => {
  it('monthly_inclusive_range', () => {
    const item: ScheduledItem = {
      schedule: { kind: 'monthly', day: 5 },
      startsOn: '2026-01-01',
      endsOn: null,
    }

    expect(occurrences(item, '2027-01-01', '2027-03-31')).toEqual([
      '2027-01-05',
      '2027-02-05',
      '2027-03-05',
    ])
    expect(occurrences(item, '2027-01-05', '2027-03-05')).toEqual([
      '2027-01-05',
      '2027-02-05',
      '2027-03-05',
    ])
    expect(occurrences(item, '2027-01-06', '2027-02-04')).toEqual([])
  })

  it('clamps_to_month_end', () => {
    const item: ScheduledItem = {
      schedule: { kind: 'monthly', day: 31 },
      startsOn: '2026-01-01',
      endsOn: null,
    }

    expect(occurrences(item, '2027-01-01', '2027-04-30')).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ])
    expect(occurrences(item, '2028-02-01', '2028-02-29')).toEqual(['2028-02-29'])
  })

  it('every_n_months_anchored', () => {
    const item: ScheduledItem = {
      schedule: { kind: 'every_n_months', n: 3, day: 15 },
      startsOn: '2027-01-15',
      endsOn: null,
    }

    expect(occurrences(item, '2027-01-01', '2027-12-31')).toEqual([
      '2027-01-15',
      '2027-04-15',
      '2027-07-15',
      '2027-10-15',
    ])
    expect(occurrences(item, '2028-01-01', '2028-02-28')).toEqual(['2028-01-15'])
  })

  it('yearly', () => {
    const item: ScheduledItem = {
      schedule: { kind: 'yearly', month: 3, day: 10 },
      startsOn: '2026-01-01',
      endsOn: null,
    }
    const leap: ScheduledItem = {
      schedule: { kind: 'yearly', month: 2, day: 29 },
      startsOn: '2026-01-01',
      endsOn: null,
    }

    expect(occurrences(item, '2027-01-01', '2029-12-31')).toEqual([
      '2027-03-10',
      '2028-03-10',
      '2029-03-10',
    ])
    expect(occurrences(leap, '2027-01-01', '2028-12-31')).toEqual(['2027-02-28', '2028-02-29'])
  })

  it('once_inside_and_outside', () => {
    const item: ScheduledItem = {
      schedule: { kind: 'once', on: '2027-02-10' },
      startsOn: '2027-02-10',
      endsOn: null,
    }

    expect(occurrences(item, '2027-02-01', '2027-02-28')).toEqual(['2027-02-10'])
    expect(occurrences(item, '2027-02-10', '2027-02-10')).toEqual(['2027-02-10'])
    expect(occurrences(item, '2027-02-11', '2027-03-31')).toEqual([])
    expect(occurrences(item, '2027-01-01', '2027-02-09')).toEqual([])
  })

  it('respects_starts_and_ends', () => {
    const item: ScheduledItem = {
      schedule: { kind: 'monthly', day: 10 },
      startsOn: '2027-02-10',
      endsOn: '2027-04-09',
    }

    expect(occurrences(item, '2027-01-01', '2027-12-31')).toEqual(['2027-02-10', '2027-03-10'])
    expect(occurrences({ ...item, endsOn: '2027-04-10' }, '2027-01-01', '2027-12-31')).toEqual([
      '2027-02-10',
      '2027-03-10',
      '2027-04-10',
    ])
  })

  it('empty_for_reversed_window', () => {
    const item: ScheduledItem = {
      schedule: { kind: 'monthly', day: 5 },
      startsOn: '2026-01-01',
      endsOn: null,
    }

    expect(occurrences(item, '2027-03-01', '2027-01-01')).toEqual([])
  })
})

describe('nextOccurrence', () => {
  it('first_on_or_after_today', () => {
    const monthly: ScheduledItem = {
      schedule: { kind: 'monthly', day: 5 },
      startsOn: '2026-01-01',
      endsOn: null,
    }
    const yearly: ScheduledItem = {
      schedule: { kind: 'yearly', month: 3, day: 10 },
      startsOn: '2026-01-01',
      endsOn: null,
    }
    const once: ScheduledItem = {
      schedule: { kind: 'once', on: '2031-06-01' },
      startsOn: '2031-06-01',
      endsOn: null,
    }
    const future = { ...monthly, startsOn: '2030-01-01' }
    const ended = { ...monthly, endsOn: '2027-01-31' }

    expect(nextOccurrence(monthly, '2027-01-05')).toBe('2027-01-05')
    expect(nextOccurrence(monthly, '2027-01-06')).toBe('2027-02-05')
    expect(nextOccurrence(yearly, '2027-03-11')).toBe('2028-03-10')
    expect(nextOccurrence(once, '2027-01-01')).toBe('2031-06-01')
    expect(nextOccurrence(once, '2031-06-02')).toBeNull()
    expect(nextOccurrence(future, '2027-01-01')).toBe('2030-01-05')
    expect(nextOccurrence(ended, '2027-02-01')).toBeNull()
  })
})
