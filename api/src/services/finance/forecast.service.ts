/**
 * @file The balance forecast of each savings account: a daily balance from
 * its last known balance (day 0, the balance date) through today plus the
 * chosen days, moved by confirmed expected items, card bills and an
 * everyday-spending average. Computed on read; nothing is stored.
 *
 * - Expected items: a confirmed item's occurrences after the balance date,
 *   except one already seen: a line on its account in its direction, with its
 *   merchant (or, when it names none, an amount within 10% of its own),
 *   posted within 5 days of the occurrence and on or before the balance date.
 *   Card payment lines never count as an item's line.
 * - Card bills, for each live card paid from the account. Money paid after
 *   the balance date has not left the balance yet, so it is still an outflow.
 *   The latest statement's total due less what was paid towards it up to the
 *   balance date (paid as the card alerts count it) enters on its due date,
 *   or, when that date is already past at the balance date, the day after
 *   the balance date as an overdue bill; its total already carries any
 *   earlier bill left unpaid. Each earlier statement enters as what was paid
 *   towards it after the balance date and up to the next statement date:
 *   on its due date what was paid by then, and a late payment on its own day.
 *   Those payments are read in one window, from the balance date (or the
 *   first statement date) to the latest statement date, and each goes to the
 *   statement before it, so no payment counts for two statements, even one
 *   whose two legs fall either side of a statement date. The cycles after the latest due date are
 *   estimated monthly on its day of the month, at the mean total due of the
 *   last three statements.
 * - Everyday spending: the account's spending (the shared spend rule) over
 *   the three full months before the balance date's month, without
 *   transfers, card payments and the lines of confirmed items, averaged over
 *   the months of those three that hold any of its lines (none: no everyday
 *   spending, and the page says so) and spread evenly per day.
 *
 * Accounts with no known balance are listed as stale; cards with no live
 * paying account, or one that is not a savings account, or no statement
 * printing both a due date and a total due, are listed as unlinked with the
 * reason. Days are Asia/Kolkata calendar days.
 */
import {
  FINANCE_ALERT_TIME_ZONE,
  FORECAST_CARD_BILL_HISTORY,
  FORECAST_DAYS_PER_MONTH,
  FORECAST_EVERYDAY_MONTHS,
  FORECAST_MATCH_AMOUNT_PCT,
  FORECAST_MATCH_DAYS,
  INCOME_SUGGESTION_MIN_MINOR,
  INCOME_SUGGESTION_RECENT_DAYS,
  type ExpectedItemDirection,
} from '@/constants/finance.constants'
import type { FinanceAccount } from '@/database/models/finance-account.model'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import {
  FinanceAlertRepository,
  type CardStatementRow,
} from '@/repositories/finance-alert.repository'
import {
  FinanceExpectedItemRepository,
  type ExpectedItemRow,
} from '@/repositories/finance-expected-item.repository'
import {
  FinanceForecastRepository,
  type EverydayLine,
  type ForecastLine,
} from '@/repositories/finance-forecast.repository'
import { monthSpan } from '@/services/finance/budget.service'
import {
  amountIn,
  dueDateIn,
  paidTowards,
  paymentsTowards,
} from '@/services/finance/card-bill.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { addDays, occurrences, type ScheduledItem } from '@/utilities/finance-schedule.utilities'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'

const accountRepository = new FinanceAccountRepository()
const alertRepository = new FinanceAlertRepository()
const itemRepository = new FinanceExpectedItemRepository()
const forecastRepository = new FinanceForecastRepository()

/**
 * What moves a balance on a day: an expected item, a card bill printed on a
 * statement, or an estimated card bill.
 */
type ForecastEventKind = 'expected' | 'card_bill' | 'card_bill_estimate'

/**
 * One movement the projection applies.
 */
export interface ForecastEventInput {
  on: string
  kind: ForecastEventKind
  name: string
  itemId: string | null
  cardAccountId: string | null
  direction: ExpectedItemDirection
  amountMinor: number
}

/**
 * A movement with the balance right after it (before that day's everyday amount).
 */
interface ForecastEvent extends ForecastEventInput {
  balanceAfterMinor: number
}

/**
 * A warning: the balance first goes below zero, or is below zero right after a card bill.
 * `amountMinor` is the balance at that point.
 */
interface ForecastWarning {
  kind: 'below_zero' | 'card_bill_not_covered'
  on: string
  amountMinor: number
  cardAccountId: string | null
}

/**
 * One day's closing balance, with and without everyday spending.
 */
interface ForecastDay {
  on: string
  balanceMinor: number
  balanceWithoutEverydayMinor: number
}

/**
 * The projection of one account.
 */
export interface AccountForecast {
  startBalanceMinor: number
  startOn: string
  lowestMinor: number
  lowestOn: string
  endMinor: number
  everydayDailyMinor: number
  days: ForecastDay[]
  events: ForecastEvent[]
  warnings: ForecastWarning[]
}

/**
 * What `projectAccount` reads.
 */
export interface ProjectionInput {
  startOn: string
  startBalanceMinor: number
  endOn: string
  everydayDailyMinor: number
  /**
   * Whether `balanceMinor`, the lowest point and the warnings take everyday
   * spending; the forecast always passes true.
   */
  includeEveryday: boolean
  events: ForecastEventInput[]
}

/**
 * The household's forecast.
 */
export interface Forecast {
  today: string
  /**
   * Whether the forecast has income: `none_confirmed` when no live savings
   * account has a confirmed inflow item, else `suggestions_pending` when one
   * has a suggested inflow item of at least ₹10,000 suggested within the last
   * 30 days, else `ok`.
   */
  incomeStatus: IncomeStatus
  accounts: (AccountForecast & {
    accountId: string
    name: string
    /**
     * How many of the three months the everyday average is built from hold
     * any line of the account (0 to 3).
     */
    everydayMonths: number
  })[]
  unlinkedCards: {
    accountId: string
    name: string
    reason: 'no_paying_account' | 'paying_account_not_savings' | 'no_bill_data'
  }[]
  stale: { accountId: string; name: string; startOn: null }[]
}

/**
 * Project one account's balance day by day. Pure. Day 0 is `startOn` at
 * `startBalanceMinor`; each day applies its inflows, then its outflows, then
 * (after day 0) the everyday amount. Events outside the days are ignored.
 * @param input - The start, the last day, the everyday amount and the events.
 * @returns The daily balances, the events with the balance after each, the
 * lowest point (its first day on a tie), the closing balance and the warnings.
 */
export function projectAccount(input: ProjectionInput): AccountForecast {
  const endOn = input.endOn > input.startOn ? input.endOn : input.startOn
  const byDay = new Map<string, ForecastEventInput[]>()
  /**
   * Inflows first on a day.
   */
  const rank = (event: ForecastEventInput): number => (event.direction === 'inflow' ? 0 : 1)
  const ordered = input.events
    .filter((event) => event.on >= input.startOn && event.on <= endOn)
    .toSorted((a, b) => rank(a) - rank(b))
  for (const event of ordered) byDay.set(event.on, [...(byDay.get(event.on) ?? []), event])

  let withEveryday = input.startBalanceMinor
  let withoutEveryday = input.startBalanceMinor
  const days: ForecastDay[] = []
  const events: ForecastEvent[] = []
  const warnings: ForecastWarning[] = []
  let isBelowZero = false
  for (let on = input.startOn; on <= endOn; on = addDays(on, 1)) {
    for (const event of byDay.get(on) ?? []) {
      const change = event.direction === 'inflow' ? event.amountMinor : -event.amountMinor
      withEveryday += change
      withoutEveryday += change
      const balanceAfterMinor = input.includeEveryday ? withEveryday : withoutEveryday
      events.push({ ...event, balanceAfterMinor })
      if (event.kind !== 'expected' && balanceAfterMinor < 0) {
        warnings.push({
          kind: 'card_bill_not_covered',
          on,
          amountMinor: balanceAfterMinor,
          cardAccountId: event.cardAccountId,
        })
      }
    }
    if (on > input.startOn) withEveryday -= input.everydayDailyMinor
    const balanceMinor = input.includeEveryday ? withEveryday : withoutEveryday
    days.push({ on, balanceMinor, balanceWithoutEverydayMinor: withoutEveryday })
    if (!isBelowZero && balanceMinor < 0) {
      isBelowZero = true
      warnings.push({ kind: 'below_zero', on, amountMinor: balanceMinor, cardAccountId: null })
    }
  }

  let lowest = days[0] as ForecastDay
  for (const day of days) if (day.balanceMinor < lowest.balanceMinor) lowest = day
  return {
    startBalanceMinor: input.startBalanceMinor,
    startOn: input.startOn,
    lowestMinor: lowest.balanceMinor,
    lowestOn: lowest.on,
    endMinor: days.at(-1)?.balanceMinor ?? input.startBalanceMinor,
    everydayDailyMinor: input.everydayDailyMinor,
    days,
    events,
    warnings,
  }
}

/**
 * The whole days from one calendar day to another.
 * @param from - `YYYY-MM-DD`.
 * @param to - `YYYY-MM-DD`.
 * @returns Positive when `to` is later.
 */
function daysFrom(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/**
 * Whether a line is the kind an item's occurrence is: its direction, and its
 * merchant (both normalised as at import, so spacing, case and separators do
 * not matter) or, when the item names none, an amount within 10% of the item's.
 * @param item - The item.
 * @param line - The line.
 * @returns True for a line of the item.
 */
function isItemLine(item: ExpectedItemRow, line: ForecastLine): boolean {
  if (line.direction !== item.direction) return false
  if (item.matchMerchant !== null) {
    return normaliseMerchant(line.merchant) === normaliseMerchant(item.matchMerchant)
  }
  return isItemAmount(item, line.amountMinor)
}

/**
 * Whether an amount is within 10% of an item's.
 * @param item - The item.
 * @param amountMinor - The amount, in paise.
 * @returns True when near enough to be the item's.
 */
export function isItemAmount(item: { amountMinor: number }, amountMinor: number): boolean {
  return (
    Math.abs(amountMinor - item.amountMinor) * 100 <= item.amountMinor * FORECAST_MATCH_AMOUNT_PCT
  )
}

/**
 * An item's schedule with its start moved back before a day, keeping an
 * every-n-months item on its months, so its days can be found in the past.
 * @param item - The item.
 * @param before - A day the schedule must reach back to.
 * @returns The schedule and its bounds.
 */
function reachingBack(item: ScheduledItem, before: string): ScheduledItem {
  const { schedule } = item
  if (schedule.kind === 'once' || item.startsOn <= before) return item
  if (schedule.kind !== 'every_n_months') return { ...item, startsOn: before }
  const [year, month] = item.startsOn.split('-').map(Number) as [number, number]
  const [fromYear, fromMonth] = before.split('-').map(Number) as [number, number]
  const gap = (year - fromYear) * 12 + (month - fromMonth)
  const back = Math.ceil((gap + 1) / schedule.n) * schedule.n
  const first = new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 10)
  return { ...item, startsOn: first }
}

/**
 * Whether a spending line is a confirmed item's: with the item's merchant,
 * anywhere in the window; without one, near a day the item falls on, whether
 * or not the item had started then.
 * @param items - The account's confirmed items.
 * @param line - The line.
 * @returns True when the line belongs to an item.
 */
function isAnyItemLine(items: ExpectedItemRow[], line: ForecastLine): boolean {
  return items.some((item) => {
    if (!isItemLine(item, line)) return false
    if (item.matchMerchant !== null) return true
    return isNearOccurrence(item, line.postedOn)
  })
}

/**
 * Whether a day is within 5 days of a day an item falls on, whether or not
 * the item had started then.
 * @param item - The item.
 * @param on - The day, `YYYY-MM-DD`.
 * @returns True when an occurrence is near.
 */
export function isNearOccurrence(item: ScheduledItem, on: string): boolean {
  const from = addDays(on, -FORECAST_MATCH_DAYS)
  return occurrences(reachingBack(item, from), from, addDays(on, FORECAST_MATCH_DAYS)).length > 0
}

/**
 * The account's everyday spending per day: its spending lines that are not a
 * confirmed item's, averaged over the months that hold any of its lines and
 * spread over the average month.
 * @param lines - The account's spending lines over the months.
 * @param items - The account's confirmed items.
 * @param months - How many of the months hold any line of the account.
 * @returns Whole paise per day, never below 0; 0 when no month holds a line.
 */
function everydayDaily(lines: EverydayLine[], items: ExpectedItemRow[], months: number): number {
  if (months <= 0) return 0
  const total = lines
    .filter((line) => !isAnyItemLine(items, line))
    .reduce((sum, line) => sum + line.spendMinor, 0)
  const divisor = Math.min(months, FORECAST_EVERYDAY_MONTHS)
  return Math.max(0, Math.round(total / divisor / FORECAST_DAYS_PER_MONTH))
}

/**
 * The occurrences of the account's confirmed items after the balance date,
 * without those already seen in its lines. A line marks one occurrence at most.
 * @param items - The account's confirmed items.
 * @param lines - The account's lines up to the balance date.
 * @param startOn - The balance date.
 * @param endOn - The last day.
 * @returns The events.
 */
function itemEvents(
  items: ExpectedItemRow[],
  lines: ForecastLine[],
  startOn: string,
  endOn: string
): ForecastEventInput[] {
  const used = new Set<ForecastLine>()
  const events: ForecastEventInput[] = []
  for (const item of items) {
    for (const on of occurrences(item, addDays(startOn, 1), endOn)) {
      const seen = lines.find(
        (line) =>
          !used.has(line) &&
          line.postedOn <= startOn &&
          Math.abs(daysFrom(line.postedOn, on)) <= FORECAST_MATCH_DAYS &&
          isItemLine(item, line)
      )
      if (seen !== undefined) {
        used.add(seen)
        continue
      }
      events.push({
        on,
        kind: 'expected',
        name: item.name,
        itemId: item.id,
        cardAccountId: null,
        direction: item.direction,
        amountMinor: item.amountMinor,
      })
    }
  }
  return events
}

/**
 * A card statement with the due date and total due it prints.
 */
interface Bill {
  statement: CardStatementRow
  dueOn: string
  totalDueMinor: number
}

/**
 * The statements that print both a due date and a total due.
 * @param statements - A card's statements, oldest first.
 * @returns Their bills, oldest first.
 */
function billsOf(statements: CardStatementRow[]): Bill[] {
  return statements.flatMap((statement): Bill[] => {
    const dueOn = dueDateIn(statement.summary)
    const totalDueMinor = amountIn(statement.summary, 'total_due_minor')
    return dueOn === null || totalDueMinor === undefined
      ? []
      : [{ statement, dueOn, totalDueMinor }]
  })
}

/**
 * One card's bills charged to the account: the latest statement's total
 * less what was paid by the balance date (on its due date, or the day after
 * the balance date when already overdue), what was paid towards earlier
 * statements after the balance date (on the due date, or the day paid when
 * late), and the estimated cycles after the latest due date.
 * @param tenantId - The household.
 * @param statements - The card's statements, oldest first.
 * @param startOn - The paying account's balance date.
 * @param endOn - The last day.
 * @returns The events.
 */
async function cardBillEvents(
  tenantId: string,
  statements: CardStatementRow[],
  startOn: string,
  endOn: string
): Promise<ForecastEventInput[]> {
  const bills = billsOf(statements)
  const latest = bills.at(-1)
  if (latest === undefined) return []
  const cardName = latest.statement.cardName
  const events: ForecastEventInput[] = []
  /**
   * A known bill's outflow.
   */
  const bill = (
    on: string,
    amountMinor: number,
    name = `${cardName} bill`
  ): ForecastEventInput => ({
    on,
    kind: 'card_bill',
    name,
    itemId: null,
    cardAccountId: latest.statement.accountId,
    direction: 'outflow',
    amountMinor,
  })
  // Payments after the balance date are still in the balance, so they stay outflows.
  const earlier = bills.slice(0, -1)
  const first = earlier[0]
  const from = first && startOn < first.statement.periodEnd ? first.statement.periodEnd : startOn
  // One window for all, so a payment with legs either side of a statement date counts once.
  const payments =
    first === undefined
      ? []
      : await paymentsTowards(tenantId, latest.statement, latest.statement.periodEnd, from)
  for (const [index, statement] of earlier.entries()) {
    const nextPeriodEnd = (bills[index + 1] as Bill).statement.periodEnd
    const own = payments.filter(
      (payment) => payment.on > statement.statement.periodEnd && payment.on <= nextPeriodEnd
    )
    const byDueMinor = own
      .filter((payment) => payment.on <= statement.dueOn)
      .reduce((sum, payment) => sum + payment.amountMinor, 0)
    if (byDueMinor > 0) events.push(bill(statement.dueOn, byDueMinor))
    for (const payment of own) {
      if (payment.on > statement.dueOn && payment.amountMinor > 0) {
        events.push(bill(payment.on, payment.amountMinor))
      }
    }
  }
  // The latest total due already carries any earlier bill left unpaid.
  if (latest.totalDueMinor > 0) {
    const leftMinor =
      latest.totalDueMinor - (await paidTowards(tenantId, latest.statement, startOn))
    if (leftMinor > 0 && latest.dueOn >= startOn) {
      events.push(bill(latest.dueOn, leftMinor))
    } else if (leftMinor > 0) {
      events.push(bill(addDays(startOn, 1), leftMinor, `${cardName} bill (overdue)`))
    }
  }

  const recent = bills.slice(-FORECAST_CARD_BILL_HISTORY)
  const meanMinor = Math.round(
    recent.reduce((sum, row) => sum + row.totalDueMinor, 0) / recent.length
  )
  if (meanMinor <= 0) return events
  const cycles: ScheduledItem = {
    schedule: { kind: 'monthly', day: Number(latest.dueOn.slice(8, 10)) },
    startsOn: addDays(latest.dueOn, 1),
    endsOn: null,
  }
  for (const on of occurrences(cycles, addDays(startOn, 1), endOn)) {
    events.push({
      on,
      kind: 'card_bill_estimate',
      name: `${cardName} bill`,
      itemId: null,
      cardAccountId: latest.statement.accountId,
      direction: 'outflow',
      amountMinor: meanMinor,
    })
  }
  return events
}

/**
 * Accounts by name, then id.
 * @param a - One account.
 * @param b - The other.
 * @returns The order.
 */
function byName(a: FinanceAccount, b: FinanceAccount): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
}

/**
 * Whether the household's forecast has its income in it.
 */
export type IncomeStatus = 'ok' | 'suggestions_pending' | 'none_confirmed'

/**
 * What the household's inflow items say about its income.
 */
export interface IncomeState {
  status: IncomeStatus
  /**
   * The live savings accounts with a pending suggested inflow item: at least
   * ₹10,000 and suggested within the last 30 days.
   */
  suggestedAccountIds: Set<string>
}

/**
 * The household's income state from its live accounts and its confirmed and
 * suggested items (items on deleted accounts or deleted items are never
 * listed, and only savings accounts count). A suggestion counts as pending
 * only when it is at least ₹10,000 and was suggested (Asia/Kolkata day)
 * within 30 days of today; a smaller or older one is left to the reader.
 * @param accounts - The live accounts.
 * @param items - The live confirmed and suggested items.
 * @param today - Today, `YYYY-MM-DD` in Asia/Kolkata.
 * @returns The status and the savings accounts with a pending suggested inflow.
 */
function incomeStateOf(
  accounts: FinanceAccount[],
  items: ExpectedItemRow[],
  today: string
): IncomeState {
  const savingsIds = new Set(
    accounts.filter((account) => account.kind === 'savings').map((account) => account.id)
  )
  const inflows = items.filter(
    (item) => item.direction === 'inflow' && savingsIds.has(item.accountId)
  )
  const recentFrom = addDays(today, -INCOME_SUGGESTION_RECENT_DAYS)
  const suggestedAccountIds = new Set(
    inflows
      .filter(
        (item) =>
          item.status === 'suggested' &&
          item.amountMinor >= INCOME_SUGGESTION_MIN_MINOR &&
          isoDayInZone(item.createdAt, FINANCE_ALERT_TIME_ZONE) >= recentFrom
      )
      .map((item) => item.accountId)
  )
  let status: IncomeStatus = 'ok'
  if (!inflows.some((item) => item.status === 'confirmed')) status = 'none_confirmed'
  else if (suggestedAccountIds.size > 0) status = 'suggestions_pending'
  return { status, suggestedAccountIds }
}

/**
 * The household's income state on a day.
 * @param tenantId - The household.
 * @param today - Today, `YYYY-MM-DD` in Asia/Kolkata.
 * @returns The status and the accounts with a pending suggested inflow.
 */
export async function getIncomeState(tenantId: string, today: string): Promise<IncomeState> {
  const [accounts, items] = await Promise.all([
    accountRepository.listLive(tenantId),
    itemRepository.listLive(tenantId, ['confirmed', 'suggested']),
  ])
  return incomeStateOf(accounts, items, today)
}

/**
 * The household's forecast through today plus some days.
 * @param tenantId - The household.
 * @param today - Today, `YYYY-MM-DD` in Asia/Kolkata.
 * @param days - How many days past today the series runs.
 * @returns Each savings account's forecast, the cards with no paying account
 * and the accounts with no known balance.
 */
export async function getForecast(
  tenantId: string,
  today: string,
  days: number
): Promise<Forecast> {
  const endOn = addDays(today, days)
  const [accounts, statements, allItems] = await Promise.all([
    accountRepository.listLive(tenantId),
    alertRepository.listCardStatements(tenantId),
    itemRepository.listLive(tenantId, ['confirmed', 'suggested']),
  ])
  const income = incomeStateOf(accounts, allItems, today)
  const items = allItems.filter((item) => item.status === 'confirmed')
  const kindOf = new Map(accounts.map((account) => [account.id, account.kind]))
  const unlinkedCards = accounts
    .filter((account) => account.kind === 'credit_card')
    .toSorted(byName)
    .flatMap((card): Forecast['unlinkedCards'] => {
      const payingKind =
        card.paysFromAccountId === null ? undefined : kindOf.get(card.paysFromAccountId)
      let reason: Forecast['unlinkedCards'][number]['reason'] | null = null
      if (payingKind === undefined) reason = 'no_paying_account'
      else if (payingKind !== 'savings') reason = 'paying_account_not_savings'
      else if (billsOf(statements.filter((row) => row.accountId === card.id)).length === 0) {
        reason = 'no_bill_data'
      }
      return reason === null ? [] : [{ accountId: card.id, name: card.name, reason }]
    })

  const forecast: Forecast = {
    today,
    incomeStatus: income.status,
    accounts: [],
    unlinkedCards,
    stale: [],
  }
  for (const account of accounts.filter((row) => row.kind === 'savings').toSorted(byName)) {
    const balance = await alertRepository.latestBalance(tenantId, account.id)
    if (balance === undefined) {
      forecast.stale.push({ accountId: account.id, name: account.name, startOn: null })
      continue
    }
    const startOn = balance.asOf
    const accountItems = items.filter((item) => item.accountId === account.id)
    const months = monthSpan(startOn.slice(0, 7)).before
    const [lines, spending, everydayMonths] = await Promise.all([
      forecastRepository.listLines(
        tenantId,
        account.id,
        addDays(startOn, -FORECAST_MATCH_DAYS),
        startOn
      ),
      forecastRepository.listEverydayLines(tenantId, account.id, months.from, months.to),
      forecastRepository.countMonthsWithLines(tenantId, account.id, months.from, months.to),
    ])
    const events = itemEvents(accountItems, lines, startOn, endOn)
    const cardIds = new Set(
      statements
        .filter((statement) => statement.paysFromAccountId === account.id)
        .map((statement) => statement.accountId)
    )
    for (const cardId of cardIds) {
      const cardStatements = statements.filter((statement) => statement.accountId === cardId)
      events.push(...(await cardBillEvents(tenantId, cardStatements, startOn, endOn)))
    }
    const projection = projectAccount({
      startOn,
      startBalanceMinor: balance.balanceMinor,
      endOn,
      everydayDailyMinor: everydayDaily(spending, accountItems, everydayMonths),
      includeEveryday: true,
      events: events.toSorted((a, b) => a.on.localeCompare(b.on)),
    })
    forecast.accounts.push({
      accountId: account.id,
      name: account.name,
      ...projection,
      everydayMonths,
    })
  }
  return forecast
}
