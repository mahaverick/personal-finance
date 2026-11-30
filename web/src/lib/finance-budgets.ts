/**
 * @file How the Budgets page words a budget's pace and a target's status, and
 * moves between months. Amounts are integer paise; the percentages the API
 * sends are for display only and decide nothing here.
 */
import { formatInr, monthLabel } from '@/lib/finance-format'
import { formatDay } from '@/lib/finance-holdings'
import type { BudgetsOverview, FinanceCategory, SpendTargetStatus } from '@/types/finance.types'

/** What `paceLabel` reads of a budget row. */
export interface PaceInput {
  amountMinor: number
  spentMinor: number
  /** What a steady pace would have spent by today; null outside the current month. */
  expectedByTodayMinor: number | null
}

/**
 * The words beside a budget's bar.
 * @param budget - The row's amount, spend and pace.
 * @param isIncomplete - True when some account's statements stop short of the month (or today):
 * the current month's pace words then end "so far", since more spending may still arrive.
 * @returns "Over by ₹x" past the amount; in the current month "Ahead of pace" or "On pace"
 * (with " so far" when incomplete); in any other month "Under by ₹x" (or "On budget" to the rupee).
 */
export function paceLabel(budget: PaceInput, isIncomplete = false): string {
  if (budget.spentMinor > budget.amountMinor) {
    return `Over by ${formatInr(budget.spentMinor - budget.amountMinor)}`
  }
  if (budget.expectedByTodayMinor !== null) {
    const words = budget.spentMinor > budget.expectedByTodayMinor ? 'Ahead of pace' : 'On pace'
    return isIncomplete ? `${words} so far` : words
  }
  return budget.spentMinor === budget.amountMinor
    ? 'On budget'
    : `Under by ${formatInr(budget.amountMinor - budget.spentMinor)}`
}

/** The statuses' badge words. */
const TARGET_STATUS_LABELS: Record<SpendTargetStatus, string> = {
  reached: 'Reached',
  on_track: 'On track',
  behind: 'Behind',
  ended_short: 'Ended short',
  not_started: 'Not started',
}

/**
 * A target status as its badge words.
 * @param status - The API's status.
 */
export function targetStatusLabel(status: SpendTargetStatus): string {
  return TARGET_STATUS_LABELS[status]
}

/**
 * Typed rupees as paise, exactly: no float arithmetic.
 * @param text - "6000", "6,000.50"; at most two decimals.
 * @returns Integer paise, or null when the text is not an amount.
 */
export function rupeesToMinor(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.replaceAll(',', '').trim())
  if (match === null) return null
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(minor) ? minor : null
}

/**
 * Paise as plain rupees for an input: whole rupees without decimals.
 * @param minor - Integer paise.
 * @returns "6000" or "6000.50".
 */
export function minorToRupees(minor: number): string {
  const rupees = Math.floor(minor / 100)
  const paise = minor % 100
  return paise === 0 ? String(rupees) : `${rupees}.${String(paise).padStart(2, '0')}`
}

/**
 * The month a step away.
 * @param month - `YYYY-MM`.
 * @param step - -1 for the month before, 1 for the one after.
 */
export function adjacentMonth(month: string, step: -1 | 1): string {
  const [year = 0, number = 1] = month.split('-').map(Number)
  const index = year * 12 + (number - 1) + step
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
}

/** The months a picker offers. */
export const MONTH_CHOICE_COUNT = 12

/**
 * The picker's months: twelve ending at the newest, and the shown month too when it is older.
 * @param newest - The current month, `YYYY-MM`.
 * @param shown - The month on screen.
 */
export function monthChoices(newest: string, shown: string): { value: string; label: string }[] {
  const months = [newest]
  while (months.length < MONTH_CHOICE_COUNT) months.push(adjacentMonth(months.at(-1)!, -1))
  if (!months.includes(shown)) months.push(shown)
  return months.map((value) => ({ value, label: monthLabel(value) }))
}

/** The spend categories as choices, a child under its parent's name. */
export function categoryChoices(
  categories: readonly FinanceCategory[]
): { value: string; label: string }[] {
  const byId = new Map(categories.map((category) => [category.id, category]))
  return categories
    .filter((category) => category.kind === 'spend')
    .map((category) => {
      const parent = category.parentId === null ? undefined : byId.get(category.parentId)
      return {
        value: category.id,
        label: parent === undefined ? category.name : `${parent.name} › ${category.name}`,
      }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}

const LONG_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/**
 * A `YYYY-MM` month in full words.
 * @param month - `YYYY-MM`.
 * @returns "November 2026", or the input when it is not a month.
 */
export function longMonthLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month)
  const name = match === null ? undefined : LONG_MONTH_NAMES[Number(match[2]) - 1]
  return match === null || name === undefined ? month : `${name} ${match[1]}`
}

/**
 * Names joined for a sentence: "A", "A and B", "A, B and C".
 * @param names - The names.
 */
function joinNames(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * The coverage note's sentences: accounts whose statements stop inside the
 * month, grouped by the day they reach, then the accounts with none for it.
 * @param overview - The month's budgets overview.
 * @returns "Statements reach only 20 Nov 2026 for A." per day, then "No statement for November 2026 yet for B and C."
 */
export function coverageSentences(overview: BudgetsOverview): string[] {
  const byDay = new Map<string, string[]>()
  for (const account of overview.dataThrough) {
    if (account.periodEnd === null || !overview.partialAccountIds.includes(account.accountId)) {
      continue
    }
    byDay.set(account.periodEnd, [...(byDay.get(account.periodEnd) ?? []), account.name])
  }
  const sentences = [...byDay.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([day, names]) => `Statements reach only ${formatDay(day)} for ${joinNames(names)}.`)
  const none = overview.dataThrough
    .filter((account) => overview.uncoveredAccountIds.includes(account.accountId))
    .map((account) => account.name)
  if (none.length > 0) {
    sentences.push(`No statement for ${longMonthLabel(overview.month)} yet for ${joinNames(none)}.`)
  }
  return sentences
}
