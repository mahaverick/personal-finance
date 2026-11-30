/**
 * @file How the Holdings page orders and shows a holdings view. Amounts are
 * integer paise and quantities decimal strings: quantities are compared as
 * text, never parsed to floats.
 */
import { formatInr } from '@/lib/finance-format'
import type { Holding } from '@/types/finance.types'

/** The columns a holdings table can be sorted by. */
export type HoldingsSortKey =
  | 'name'
  | 'sector'
  | 'instrumentType'
  | 'quantity'
  | 'longTerm'
  | 'pledged'
  | 'discrepant'
  | 'average'
  | 'last'
  | 'invested'
  | 'present'
  | 'pnl'
  | 'pnlPct'
  | 'share'

/** One sort: the column and which way. */
export interface HoldingsSort {
  key: HoldingsSortKey
  direction: 'asc' | 'desc'
}

/** Biggest holding first. */
export const DEFAULT_HOLDINGS_SORT: HoldingsSort = { key: 'present', direction: 'desc' }

/** The columns that sort as text, so their first click goes A to Z. */
const TEXT_KEYS: readonly HoldingsSortKey[] = ['name', 'sector', 'instrumentType']

/**
 * The sort a click on a column header asks for.
 * @param current - The sort now.
 * @param key - The clicked column.
 * @returns The same column flipped, or the new column in its natural direction.
 */
export function nextSort(current: HoldingsSort, key: HoldingsSortKey): HoldingsSort {
  if (current.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { key, direction: TEXT_KEYS.includes(key) ? 'asc' : 'desc' }
}

/** Compares two non-negative decimal strings ("10.25") without parsing them to numbers. */
function compareDecimal(a: string, b: string): number {
  const [aWhole = '0', aFraction = ''] = a.split('.')
  const [bWhole = '0', bFraction = ''] = b.split('.')
  const wholeA = aWhole.replace(/^0+(?=\d)/, '')
  const wholeB = bWhole.replace(/^0+(?=\d)/, '')
  if (wholeA.length !== wholeB.length) return wholeA.length - wholeB.length
  if (wholeA !== wholeB) return wholeA < wholeB ? -1 : 1
  const width = Math.max(aFraction.length, bFraction.length)
  const fractionA = aFraction.padEnd(width, '0')
  const fractionB = bFraction.padEnd(width, '0')
  if (fractionA === fractionB) return 0
  return fractionA < fractionB ? -1 : 1
}

/** Compares two rows on one column, ascending. A missing value is handled by the caller. */
function compareOn(key: HoldingsSortKey, a: Holding, b: Holding): number {
  switch (key) {
    case 'name':
      return a.symbol.localeCompare(b.symbol)
    case 'sector':
      return (a.sector ?? '').localeCompare(b.sector ?? '')
    case 'instrumentType':
      return (a.instrumentType ?? '').localeCompare(b.instrumentType ?? '')
    case 'quantity':
      return compareDecimal(a.quantity, b.quantity)
    case 'longTerm':
      return compareDecimal(a.quantityLongTerm ?? '0', b.quantityLongTerm ?? '0')
    case 'pledged':
      return compareDecimal(a.quantityPledged, b.quantityPledged)
    case 'discrepant':
      return compareDecimal(a.quantityDiscrepant, b.quantityDiscrepant)
    case 'average':
      return a.averagePriceMinor - b.averagePriceMinor
    case 'last':
      return a.lastPriceMinor - b.lastPriceMinor
    case 'invested':
      return a.investedMinor - b.investedMinor
    case 'present':
      return a.presentMinor - b.presentMinor
    case 'pnl':
      return a.pnlMinor - b.pnlMinor
    case 'pnlPct':
      return a.pnlPct - b.pnlPct
    case 'share':
      return a.sharePct - b.sharePct
  }
}

/**
 * Orders holdings by a column. A missing long-term quantity sorts last in
 * either direction. The input is left as it is.
 * @param rows - The holdings.
 * @param sort - The column and direction.
 * @returns A new array.
 */
export function sortHoldings(rows: readonly Holding[], sort: HoldingsSort): Holding[] {
  const sign = sort.direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (sort.key === 'longTerm') {
      if (a.quantityLongTerm === null && b.quantityLongTerm !== null) return 1
      if (a.quantityLongTerm !== null && b.quantityLongTerm === null) return -1
    }
    return sign * compareOn(sort.key, a, b)
  })
}

/** Whether a decimal string is zero ("0", "0.000"). */
function isZero(quantity: string): boolean {
  return /^0*\.?0*$/.test(quantity)
}

/**
 * Which optional columns a table shows: pledged and discrepant quantities
 * appear only when some row has one.
 * @param rows - The table's rows.
 */
export function visibleColumns(rows: readonly Holding[]): {
  pledged: boolean
  discrepant: boolean
} {
  return {
    pledged: rows.some((row) => !isZero(row.quantityPledged)),
    discrepant: rows.some((row) => !isZero(row.quantityDiscrepant)),
  }
}

/**
 * A gain with its sign in the text, so colour never carries it alone.
 * @param minor - Paise; negative for a loss.
 * @returns "+₹1,500.00", "−₹1,500.00", or "₹0.00".
 */
export function formatGain(minor: number): string {
  if (minor === 0) return formatInr(0)
  return `${minor > 0 ? '+' : '−'}${formatInr(Math.abs(minor))}`
}

/**
 * A percentage with its sign in the text.
 * @param value - A percent, such as 12.345.
 * @returns "+12.35%", "−0.50%", or "0.00%".
 */
export function formatPercent(value: number): string {
  const text = Math.abs(value).toFixed(2)
  if (Number(text) === 0) return '0.00%'
  return `${value > 0 ? '+' : '−'}${text}%`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * A `YYYY-MM-DD` day as words, read as written so no time zone can move it.
 * @param day - The day.
 * @returns "30 Nov 2026", or the input when it is not a day.
 */
export function formatDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  const month = match === null ? undefined : MONTHS[Number(match[2]) - 1]
  return match === null || month === undefined ? day : `${Number(match[3])} ${month} ${match[1]}`
}

/**
 * The gain's colour class, by sign. The sign is in the text too, so colour never carries it alone.
 * @param minor - Paise; negative for a loss.
 */
export function gainTone(minor: number): string {
  if (minor > 0) return 'text-success'
  if (minor < 0) return 'text-destructive'
  return ''
}
