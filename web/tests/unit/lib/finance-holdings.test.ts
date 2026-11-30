import { describe, expect, it } from 'vite-plus/test'
import {
  DEFAULT_HOLDINGS_SORT,
  formatDay,
  formatGain,
  formatPercent,
  nextSort,
  sortHoldings,
  visibleColumns,
} from '@/lib/finance-holdings'
import type { Holding } from '@/types/finance.types'

/** A holding of invented figures; `over` changes what a test is about. */
function holding(symbol: string, over: Partial<Holding> = {}): Holding {
  return {
    isin: `INE000${symbol}`,
    symbol,
    assetClass: 'equity',
    sector: 'Retail',
    instrumentType: 'Equity',
    quantity: '10',
    quantityLongTerm: '10',
    quantityPledged: '0',
    quantityDiscrepant: '0',
    averagePriceMinor: 10000,
    lastPriceMinor: 12000,
    investedMinor: 100000,
    presentMinor: 120000,
    pnlMinor: 20000,
    pnlPct: 20,
    sharePct: 10,
    parts: [],
    ...over,
  }
}

describe('sortHoldings', () => {
  it('sorts_by_present_desc_by_default', () => {
    const rows = [
      holding('A', { presentMinor: 100 }),
      holding('B', { presentMinor: 300 }),
      holding('C', { presentMinor: 200 }),
    ]
    expect(DEFAULT_HOLDINGS_SORT).toEqual({ key: 'present', direction: 'desc' })
    expect(sortHoldings(rows, DEFAULT_HOLDINGS_SORT).map((r) => r.symbol)).toEqual(['B', 'C', 'A'])
    expect(rows.map((r) => r.symbol)).toEqual(['A', 'B', 'C'])
  })

  it('compares quantities as decimals without floats', () => {
    const rows = [
      holding('A', { quantity: '9' }),
      holding('B', { quantity: '10.5' }),
      holding('C', { quantity: '10.25' }),
    ]
    expect(sortHoldings(rows, { key: 'quantity', direction: 'asc' }).map((r) => r.symbol)).toEqual([
      'A',
      'C',
      'B',
    ])
  })

  it('sorts text by name and puts a missing long-term quantity last either way', () => {
    const rows = [holding('B', { quantityLongTerm: null }), holding('A', { quantityLongTerm: '5' })]
    expect(sortHoldings(rows, { key: 'name', direction: 'asc' }).map((r) => r.symbol)).toEqual([
      'A',
      'B',
    ])
    for (const direction of ['asc', 'desc'] as const) {
      expect(sortHoldings(rows, { key: 'longTerm', direction }).at(-1)?.symbol).toBe('B')
    }
  })
})

describe('sorting funds by type', () => {
  it('orders by instrumentType, not sector', () => {
    const rows = [
      holding('A', { instrumentType: 'Growth', sector: null }),
      holding('B', { instrumentType: 'Dividend', sector: null }),
    ]
    expect(
      sortHoldings(rows, { key: 'instrumentType', direction: 'asc' }).map((r) => r.symbol)
    ).toEqual(['B', 'A'])
  })
})

describe('nextSort', () => {
  it('flips the direction of the sorted column and starts a new one in its natural direction', () => {
    expect(nextSort({ key: 'present', direction: 'desc' }, 'present')).toEqual({
      key: 'present',
      direction: 'asc',
    })
    expect(nextSort({ key: 'present', direction: 'desc' }, 'name')).toEqual({
      key: 'name',
      direction: 'asc',
    })
    expect(nextSort({ key: 'name', direction: 'asc' }, 'pnl')).toEqual({
      key: 'pnl',
      direction: 'desc',
    })
  })
})

describe('visibleColumns', () => {
  it('hides_pledged_when_all_zero', () => {
    const rows = [holding('A', { quantityPledged: '0.000' }), holding('B')]
    expect(visibleColumns(rows)).toEqual({ pledged: false, discrepant: false })
  })

  it('shows a column when any row is non-zero', () => {
    const rows = [holding('A'), holding('B', { quantityPledged: '2', quantityDiscrepant: '0.5' })]
    expect(visibleColumns(rows)).toEqual({ pledged: true, discrepant: true })
  })
})

describe('formatting', () => {
  it('writes the gain with its sign in text', () => {
    expect(formatGain(150000)).toBe('+₹1,500.00')
    expect(formatGain(-150000)).toBe('−₹1,500.00')
    expect(formatGain(0)).toBe('₹0.00')
    expect(formatPercent(12.345)).toBe('+12.35%')
    expect(formatPercent(-0.5)).toBe('−0.50%')
    expect(formatPercent(0)).toBe('0.00%')
  })

  it('writes a day without moving it across a time zone', () => {
    expect(formatDay('2026-11-30')).toBe('30 Nov 2026')
    expect(formatDay('nonsense')).toBe('nonsense')
  })
})
