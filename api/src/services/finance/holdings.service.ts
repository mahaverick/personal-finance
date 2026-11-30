/**
 * @file The household holdings view: every live broker account's current
 * snapshot merged by ISIN (or by symbol when a row has none), with totals per
 * asset class. Quantities are summed as exact decimals and money stays in
 * paise; percentages are rounded to two places. Nothing here logs a symbol,
 * an ISIN or a quantity.
 */
import { FINANCE_ALERT_TIME_ZONE, HOLDINGS_STALE_DAYS } from '@/constants/finance.constants'
import type { HoldingAssetClass } from '@/constants/finance.constants'
import type { FinanceHolding } from '@/database/models/finance-holding.model'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import {
  FinanceHoldingRepository,
  type SnapshotWithHoldings,
} from '@/repositories/finance-holding.repository'
import { FinanceMemberRepository } from '@/repositories/finance-member.repository'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import type { HoldingsQuery } from '@/validators/finance.validators'

const holdingRepository = new FinanceHoldingRepository()
const accountRepository = new FinanceAccountRepository()
const memberRepository = new FinanceMemberRepository()

const MS_PER_DAY = 86_400_000

/**
 * Invested, present and profit, in paise, with the profit as a percentage of invested.
 */
interface HoldingTotals {
  investedMinor: number
  presentMinor: number
  pnlMinor: number
  pnlPct: number
}

/**
 * One account's part of a merged row.
 */
interface HoldingPart {
  accountId: string
  ownerMemberId: string | null
  quantity: string
  investedMinor: number
  presentMinor: number
}

/**
 * One merged holding.
 */
export interface MergedHolding {
  isin: string
  symbol: string
  assetClass: HoldingAssetClass
  sector: string | null
  instrumentType: string | null
  quantity: string
  quantityLongTerm: string | null
  quantityPledged: string
  quantityDiscrepant: string
  averagePriceMinor: number
  lastPriceMinor: number
  investedMinor: number
  presentMinor: number
  pnlMinor: number
  pnlPct: number
  sharePct: number
  parts: HoldingPart[]
}

/**
 * The totals per asset class and overall.
 */
export interface MergedTotals {
  equity: HoldingTotals
  mutual_funds: HoldingTotals
  total: HoldingTotals
}

/**
 * One account's header in the view.
 */
interface HoldingsAccount {
  accountId: string
  name: string
  ownerMemberId: string | null
  ownerName: string | null
  asOf: string
  /** Over `HOLDINGS_STALE_DAYS` old while viewing the latest; never for a picked `asOf`. */
  stale: boolean
  needsReview: boolean
  mismatchMinor: number
}

/**
 * The holdings response.
 */
export interface HoldingsView {
  asOf: string | null
  dates: string[]
  accounts: HoldingsAccount[]
  totals: MergedTotals
  rows: MergedHolding[]
}

/**
 * A decimal string as an integer count of 10^-`scale` units.
 * @param text - A Postgres numeric, such as `-12.50`.
 * @param scale - The digits after the point to scale to; at least the text's own.
 * @returns The scaled integer.
 */
function scaled(text: string, scale: number): bigint {
  const isNegative = text.startsWith('-')
  const [whole = '0', fraction = ''] = text.replace('-', '').split('.')
  const value = BigInt(whole + fraction.padEnd(scale, '0'))
  return isNegative ? -value : value
}

/**
 * How many digits follow the point.
 * @param text - A decimal string.
 * @returns The count.
 */
function scaleOf(text: string): number {
  return text.split('.')[1]?.length ?? 0
}

/**
 * Format a scaled integer without trailing zeros.
 * @param value - The scaled integer.
 * @param scale - Its scale.
 * @returns The decimal string.
 */
function unscaled(value: bigint, scale: number): string {
  const isNegative = value < 0n
  const digits = (isNegative ? -value : value).toString().padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale)
  let fraction = digits.slice(digits.length - scale)
  while (fraction.endsWith('0')) fraction = fraction.slice(0, -1)
  return `${isNegative ? '-' : ''}${whole}${fraction === '' ? '' : `.${fraction}`}`
}

/**
 * Add decimal strings exactly.
 * @param values - The addends.
 * @returns Their sum, with no trailing zeros.
 */
function sumDecimals(values: string[]): string {
  const scale = Math.max(0, ...values.map((value) => scaleOf(value)))
  return unscaled(
    values.reduce((total, value) => total + scaled(value, scale), 0n),
    scale
  )
}

/**
 * Divide money by a decimal quantity, rounding half up.
 * @param minor - Paise.
 * @param quantity - A positive decimal string.
 * @returns Paise per unit; 0 when the quantity is not positive.
 */
function perUnit(minor: number, quantity: string): number {
  const scale = scaleOf(quantity)
  const divisor = scaled(quantity, scale)
  if (divisor <= 0n) return 0
  const numerator = BigInt(minor) * 10n ** BigInt(scale)
  // Half-up on a signed value: round away from zero on a tie.
  const sign = numerator < 0n ? -1n : 1n
  const magnitude = numerator < 0n ? -numerator : numerator
  return Number(sign * ((2n * magnitude + divisor) / (2n * divisor)))
}

/**
 * A ratio as a percentage rounded to two places.
 * @param part - The numerator.
 * @param whole - The denominator.
 * @returns The percentage; 0 when the whole is 0.
 */
function percent(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 10_000) / 100
}

/**
 * Totals of money figures.
 * @param rows - The holdings to add up.
 * @returns Their totals.
 */
function totalsOf(
  rows: Pick<MergedHolding, 'investedMinor' | 'presentMinor' | 'pnlMinor'>[]
): HoldingTotals {
  const investedMinor = rows.reduce((total, row) => total + row.investedMinor, 0)
  const pnlMinor = rows.reduce((total, row) => total + row.pnlMinor, 0)
  return {
    investedMinor,
    presentMinor: rows.reduce((total, row) => total + row.presentMinor, 0),
    pnlMinor,
    pnlPct: percent(pnlMinor, investedMinor),
  }
}

/**
 * Shares of the total present value, as percentages to two places that add
 * to exactly 100 (the largest remainders take the rounding).
 * @param presents - Each row's present value.
 * @returns One percentage per row.
 */
function shares(presents: number[]): number[] {
  const whole = presents.reduce((total, present) => total + present, 0)
  if (whole <= 0) return presents.map(() => 0)
  const exact = presents.map((present) => (present / whole) * 10_000)
  const hundredths = exact.map((value) => Math.floor(value))
  let left = 10_000 - hundredths.reduce((total, value) => total + value, 0)
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .toSorted((a, b) => b.remainder - a.remainder || a.index - b.index)
  for (const { index } of byRemainder) {
    if (left <= 0) break
    hundredths[index] = (hundredths[index] ?? 0) + 1
    left -= 1
  }
  return hundredths.map((value) => value / 100)
}

/**
 * A holding with where it was held.
 */
interface Located {
  holding: FinanceHolding
  accountId: string
  ownerMemberId: string | null
  asOf: string
}

/**
 * Merge accounts' snapshots into one row per ISIN, or per symbol when a row
 * has no ISIN, with totals per asset class.
 * @param snapshots - The current snapshots to merge.
 * @returns The rows, largest present value first, and the totals.
 */
export function mergeHoldings(snapshots: SnapshotWithHoldings[]): {
  rows: MergedHolding[]
  totals: MergedTotals
} {
  const groups = new Map<string, Located[]>()
  for (const entry of snapshots) {
    for (const held of entry.holdings) {
      const key = held.isin === '' ? `symbol:${held.symbol}` : `isin:${held.isin}`
      const part: Located = {
        holding: held,
        accountId: entry.snapshot.accountId,
        ownerMemberId: entry.ownerMemberId,
        asOf: entry.snapshot.asOf,
      }
      groups.set(key, [...(groups.get(key) ?? []), part])
    }
  }
  const merged = [...groups.values()].map((located) => {
    // The latest-dated part describes and prices the row; a tie keeps the later account.
    let latest = located[0]!
    for (const part of located) if (part.asOf >= latest.asOf) latest = part
    const quantity = sumDecimals(located.map((part) => part.holding.quantity))
    const investedMinor = located.reduce((total, part) => total + part.holding.investedMinor, 0)
    const pnlMinor = located.reduce((total, part) => total + part.holding.pnlMinor, 0)
    // Unknown in any part (an MF row has no long-term column) makes the merged figure unknown, not a partial sum.
    const longTerm = located.map((part) => part.holding.quantityLongTerm)
    return {
      isin: latest.holding.isin,
      symbol: latest.holding.symbol,
      assetClass: latest.holding.assetClass,
      sector: latest.holding.sector,
      instrumentType: latest.holding.instrumentType,
      quantity,
      quantityLongTerm: longTerm.every((each): each is string => each !== null)
        ? sumDecimals(longTerm)
        : null,
      quantityPledged: sumDecimals(
        located.flatMap((part) => [
          part.holding.quantityPledgedMargin,
          part.holding.quantityPledgedLoan,
        ])
      ),
      quantityDiscrepant: sumDecimals(located.map((part) => part.holding.quantityDiscrepant)),
      averagePriceMinor: perUnit(investedMinor, quantity),
      lastPriceMinor: latest.holding.lastPriceMinor,
      investedMinor,
      presentMinor: located.reduce((total, part) => total + part.holding.presentMinor, 0),
      pnlMinor,
      pnlPct: percent(pnlMinor, investedMinor),
      parts: located.map((part): HoldingPart => ({
        accountId: part.accountId,
        ownerMemberId: part.ownerMemberId,
        quantity: part.holding.quantity,
        investedMinor: part.holding.investedMinor,
        presentMinor: part.holding.presentMinor,
      })),
    }
  })
  const ordered = merged.toSorted(
    (a, b) => b.presentMinor - a.presentMinor || a.symbol.localeCompare(b.symbol)
  )
  const sharePcts = shares(ordered.map((row) => row.presentMinor))
  const rows = ordered.map((row, index) => ({ ...row, sharePct: sharePcts[index] ?? 0 }))
  return {
    rows,
    totals: {
      equity: totalsOf(rows.filter((row) => row.assetClass === 'equity')),
      mutual_funds: totalsOf(rows.filter((row) => row.assetClass === 'mutual_fund')),
      total: totalsOf(rows),
    },
  }
}

/**
 * Whole days from one `YYYY-MM-DD` to a later one.
 * @param from - The earlier day.
 * @param to - The later day.
 * @returns The difference.
 */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY)
}

/**
 * The largest size of a stored check's difference, in paise.
 * @param reconciliation - The statement's stored reconciliation.
 * @returns The largest absolute difference; 0 when it has none.
 */
function largestDifference(reconciliation: Record<string, unknown> | null): number {
  const checks = reconciliation?.checks
  if (!Array.isArray(checks)) return 0
  let largest = 0
  for (const check of checks as unknown[]) {
    const difference = (check as { difference_minor?: unknown } | null)?.difference_minor
    if (typeof difference === 'number') largest = Math.max(largest, Math.abs(difference))
  }
  return largest
}

/**
 * The household's holdings: the latest current snapshot of each live broker
 * account on or before `asOf`, merged, with the dates that have a snapshot.
 * @param tenantId - The household.
 * @param query - The parsed date and person filters.
 * @param now - The instant "today" is read from, for tests.
 * @returns The view.
 */
export async function getHoldings(
  tenantId: string,
  query: HoldingsQuery,
  now: Date = new Date()
): Promise<HoldingsView> {
  const filters = {
    ...(query.asOf === undefined ? {} : { asOf: query.asOf }),
    ...(query.memberId === undefined ? {} : { memberId: query.memberId }),
  }
  const [snapshots, dates, accounts, members] = await Promise.all([
    holdingRepository.currentSnapshots(tenantId, filters),
    holdingRepository.snapshotDates(tenantId, query.memberId),
    accountRepository.listLive(tenantId),
    memberRepository.listByTenant(tenantId),
  ])
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const headers = snapshots.map((entry): HoldingsAccount => {
    const found = accounts.find((account) => account.id === entry.snapshot.accountId)
    const isReview = entry.statementStatus === 'needs_review'
    return {
      accountId: entry.snapshot.accountId,
      name: found?.name ?? '',
      ownerMemberId: entry.ownerMemberId,
      ownerName: members.find((member) => member.id === entry.ownerMemberId)?.displayName ?? null,
      asOf: entry.snapshot.asOf,
      // Staleness is about the latest view: a date the user picked is old on purpose.
      stale:
        query.asOf === undefined && daysBetween(entry.snapshot.asOf, today) > HOLDINGS_STALE_DAYS,
      needsReview: isReview,
      mismatchMinor: isReview ? largestDifference(entry.reconciliation) : 0,
    }
  })
  const { rows, totals } = mergeHoldings(snapshots)
  return {
    asOf:
      headers
        .map((header) => header.asOf)
        .toSorted()
        .at(-1) ?? null,
    dates,
    accounts: headers,
    totals,
    rows,
  }
}
