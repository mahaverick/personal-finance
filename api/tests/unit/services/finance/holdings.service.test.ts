/**
 * @file The pure holdings merge: the same ISIN across accounts is one row with
 * exact summed quantities, a weighted average price and shares that add to 100.
 */
import { describe, expect, it } from 'vite-plus/test'
import type { FinanceHoldingSnapshot } from '@/database/models/finance-holding-snapshot.model'
import type { FinanceHolding } from '@/database/models/finance-holding.model'
import type { SnapshotWithHoldings } from '@/repositories/finance-holding.repository'
import { mergeHoldings } from '@/services/finance/holdings.service'

/**
 * A holding with round numbers; the fields a test cares about are overridden.
 * @param overrides - The fields to change.
 * @returns The holding.
 */
function holding(overrides: Partial<FinanceHolding>): FinanceHolding {
  return {
    id: 'h',
    tenantId: 't',
    snapshotId: 's',
    assetClass: 'equity',
    symbol: 'TESTCO',
    isin: 'INE000000001',
    sector: null,
    instrumentType: null,
    quantity: '10',
    quantityAvailable: '10',
    quantityLongTerm: null,
    quantityPledgedMargin: '0',
    quantityPledgedLoan: '0',
    quantityDiscrepant: '0',
    averagePriceMinor: 10_000,
    lastPriceMinor: 12_000,
    investedMinor: 100_000,
    presentMinor: 120_000,
    pnlMinor: 20_000,
    lineNo: 1,
    ...overrides,
  }
}

/**
 * A snapshot of one account.
 * @param accountId - The account.
 * @param ownerMemberId - Its owner.
 * @param asOf - The snapshot date.
 * @param holdings - Its holdings.
 * @returns The snapshot with holdings.
 */
function snapshotOf(
  accountId: string,
  ownerMemberId: string,
  asOf: string,
  holdings: FinanceHolding[]
): SnapshotWithHoldings {
  return {
    snapshot: { id: `s-${accountId}`, accountId, asOf } as FinanceHoldingSnapshot,
    ownerMemberId,
    holdings,
    statementStatus: 'imported',
    reconciliation: null,
  }
}

describe('mergeHoldings', () => {
  it('merges_same_isin_across_people', () => {
    const { rows, totals } = mergeHoldings([
      snapshotOf('a1', 'm1', '2026-11-01', [holding({})]),
      snapshotOf('a2', 'm2', '2026-11-20', [
        holding({
          quantity: '5',
          quantityAvailable: '5',
          lastPriceMinor: 13_000,
          investedMinor: 65_000,
          presentMinor: 65_000,
          pnlMinor: 0,
        }),
      ]),
    ])

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      quantity: '15',
      averagePriceMinor: 11_000,
      // The later-dated part prices the row.
      lastPriceMinor: 13_000,
      investedMinor: 165_000,
      presentMinor: 185_000,
      pnlMinor: 20_000,
      pnlPct: 12.12,
      sharePct: 100,
    })
    expect(
      rows[0]!.parts.map((part) => [part.accountId, part.ownerMemberId, part.quantity])
    ).toEqual([
      ['a1', 'm1', '10'],
      ['a2', 'm2', '5'],
    ])
    expect(totals.total).toEqual({
      investedMinor: 165_000,
      presentMinor: 185_000,
      pnlMinor: 20_000,
      pnlPct: 12.12,
    })
  })

  it('share_sums_to_100', () => {
    const { rows } = mergeHoldings([
      snapshotOf(
        'a1',
        'm1',
        '2026-11-01',
        ['AAA', 'BBB', 'CCC'].map((symbol, index) =>
          holding({
            symbol,
            isin: `INE00000000${String(index + 1)}`,
            lineNo: index,
            presentMinor: 100_000,
            investedMinor: 100_000,
            pnlMinor: 0,
          })
        )
      ),
    ])

    const sum = rows.reduce((total, row) => total + row.sharePct, 0)
    expect(Math.abs(sum - 100)).toBeLessThan(0.01)
  })

  it('isin_absent_groups_by_symbol', () => {
    const { rows } = mergeHoldings([
      snapshotOf('a1', 'm1', '2026-11-01', [
        holding({ isin: '', symbol: 'FUNDX', assetClass: 'mutual_fund', quantity: '1.25' }),
        holding({ isin: '', symbol: 'FUNDY', assetClass: 'mutual_fund', lineNo: 2 }),
      ]),
      snapshotOf('a2', 'm2', '2026-11-01', [
        holding({ isin: '', symbol: 'FUNDX', assetClass: 'mutual_fund', quantity: '0.5' }),
      ]),
    ])

    expect(rows.map((row) => [row.symbol, row.quantity, row.parts.length])).toEqual(
      expect.arrayContaining([
        ['FUNDX', '1.75', 2],
        ['FUNDY', '10', 1],
      ])
    )
    expect(rows).toHaveLength(2)
  })

  it('sums_quantities_exactly_and_splits_totals_by_asset_class', () => {
    const { rows, totals } = mergeHoldings([
      snapshotOf('a1', 'm1', '2026-11-01', [
        holding({
          quantity: '0.1',
          quantityPledgedMargin: '0.1',
          quantityPledgedLoan: '0.05',
          quantityLongTerm: '0.1',
        }),
        holding({ isin: 'INF000000001', assetClass: 'mutual_fund', lineNo: 2 }),
      ]),
      snapshotOf('a2', 'm2', '2026-11-01', [
        holding({
          quantity: '0.2',
          quantityPledgedMargin: '0.2',
          quantityLongTerm: '0.2',
          quantityDiscrepant: '1',
        }),
      ]),
    ])

    const merged = rows.find((row) => row.isin === 'INE000000001')!
    expect(merged).toMatchObject({
      quantity: '0.3',
      quantityLongTerm: '0.3',
      quantityPledged: '0.35',
      quantityDiscrepant: '1',
    })
    expect(totals.equity.presentMinor).toBe(240_000)
    expect(totals.mutual_funds.presentMinor).toBe(120_000)
    expect(totals.total.presentMinor).toBe(360_000)
  })

  it('long_term_is_null_when_any_part_is_unknown', () => {
    const { rows } = mergeHoldings([
      snapshotOf('a1', 'm1', '2026-11-01', [holding({ quantityLongTerm: '4' })]),
      snapshotOf('a2', 'm2', '2026-11-01', [holding({ quantityLongTerm: null })]),
    ])

    // A partial sum would understate the long-term units, so the merge does not guess.
    expect(rows[0]!.quantityLongTerm).toBeNull()
  })

  it('answers_empty_totals_for_no_snapshots', () => {
    const { rows, totals } = mergeHoldings([])

    expect(rows).toEqual([])
    expect(totals.total).toEqual({ investedMinor: 0, presentMinor: 0, pnlMinor: 0, pnlPct: 0 })
  })
})
