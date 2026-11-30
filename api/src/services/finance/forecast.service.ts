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
 *   The latest statement, when due on or after the balance date, enters on
 *   its due date as its total due less what was paid towards it up to the
 *   balance date (paid as the card alerts count it); its total already
 *   carries any earlier bill left unpaid. Each earlier statement due on or
 *   after the balance date enters, on its due date, as what was paid towards
 *   it after the balance date (up to its due date or the next statement
 *   date, whichever is first, so no payment counts for two statements).
 *   The cycles after the latest due date are estimated monthly on its day of
 *   the month, at the mean total due of the last three statements.
 * - Everyday spending: the account's spending (the shared spend rule) over
 *   the three full months before the balance date's month, without
 *   transfers, card payments and the lines of confirmed items, spread evenly
 *   per day.
 *
 * Accounts with no known balance are listed as stale; cards with no live
 * paying account, or one that is not a savings account, are listed as
 * unlinked. Days are Asia/Kolkata calendar days.
 */
import {
  FORECAST_CARD_BILL_HISTORY,
  FORECAST_DAYS_PER_MONTH,
  FORECAST_EVERYDAY_MONTHS,
  FORECAST_MATCH_AMOUNT_PCT,
  FORECAST_MATCH_DAYS,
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
import { amountIn, dueDateIn, paidTowards } from '@/services/finance/card-bill.service'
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
  accounts: (AccountForecast & { accountId: string; name: string })[]
  unlinkedCards: {
    accountId: string
    name: string
    reason: 'no_paying_account' | 'paying_account_not_savings'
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
  return (
    Math.abs(line.amountMinor - item.amountMinor) * 100 <=
    item.amountMinor * FORECAST_MATCH_AMOUNT_PCT
  )
}

/**
 * An item's schedule with its start moved back before a day, keeping an
 * every-n-months item on its months, so its days can be found in the past.
 * @param item - The item.
 * @param before - A day the schedule must reach back to.
 * @returns The schedule and its bounds.
 */
function reachingBack(item: ExpectedItemRow, before: string): ScheduledItem {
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
    const from = addDays(line.postedOn, -FORECAST_MATCH_DAYS)
    return (
      occurrences(reachingBack(item, from), from, addDays(line.postedOn, FORECAST_MATCH_DAYS))
        .length > 0
    )
  })
}

/**
 * The account's everyday spending per day: its spending lines that are not a
 * confirmed item's, averaged per month and spread over the average month.
 * @param lines - The account's spending lines over the months.
 * @param items - The account's confirmed items.
 * @returns Whole paise per day, never below 0.
 */
function everydayDaily(lines: EverydayLine[], items: ExpectedItemRow[]): number {
  const total = lines
    .filter((line) => !isAnyItemLine(items, line))
    .reduce((sum, line) => sum + line.spendMinor, 0)
  return Math.max(0, Math.round(total / FORECAST_EVERYDAY_MONTHS / FORECAST_DAYS_PER_MONTH))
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
 * One card's bills charged to the account: the latest statement's total
 * less what was paid by the balance date, what was paid towards earlier
 * statements after the balance date, and the estimated cycles after the
 * latest due date.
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
  const bills = statements.flatMap((statement): Bill[] => {
    const dueOn = dueDateIn(statement.summary)
    const totalDueMinor = amountIn(statement.summary, 'total_due_minor')
    return dueOn === null || totalDueMinor === undefined
      ? []
      : [{ statement, dueOn, totalDueMinor }]
  })
  const latest = bills.at(-1)
  if (latest === undefined) return []
  const card = {
    cardAccountId: latest.statement.accountId,
    name: `${latest.statement.cardName} bill`,
  }
  const events: ForecastEventInput[] = []
  /**
   * A known bill's outflow on its due date.
   */
  const bill = (on: string, amountMinor: number): ForecastEventInput => ({
    on,
    kind: 'card_bill',
    ...card,
    itemId: null,
    direction: 'outflow',
    amountMinor,
  })
  // Payments after the balance date have not left the balance yet, so they still count as outflows.
  for (const [index, earlier] of bills.slice(0, -1).entries()) {
    if (earlier.dueOn < startOn || earlier.dueOn > endOn) continue
    const nextPeriodEnd = (bills[index + 1] as Bill).statement.periodEnd
    const through = earlier.dueOn < nextPeriodEnd ? earlier.dueOn : nextPeriodEnd
    const after = startOn > earlier.statement.periodEnd ? startOn : earlier.statement.periodEnd
    const paidMinor = await paidTowards(tenantId, earlier.statement, through, after)
    if (paidMinor > 0) events.push(bill(earlier.dueOn, paidMinor))
  }
  // The latest total due already carries any earlier bill left unpaid.
  if (latest.dueOn >= startOn && latest.dueOn <= endOn && latest.totalDueMinor > 0) {
    const leftMinor =
      latest.totalDueMinor - (await paidTowards(tenantId, latest.statement, startOn))
    if (leftMinor > 0) events.push(bill(latest.dueOn, leftMinor))
  }

  const recent = bills.slice(-FORECAST_CARD_BILL_HISTORY)
  const meanMinor = Math.round(
    recent.reduce((sum, bill) => sum + bill.totalDueMinor, 0) / recent.length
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
      ...card,
      itemId: null,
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
  const [accounts, statements, items] = await Promise.all([
    accountRepository.listLive(tenantId),
    alertRepository.listCardStatements(tenantId),
    itemRepository.listLive(tenantId, ['confirmed']),
  ])
  const kindOf = new Map(accounts.map((account) => [account.id, account.kind]))
  const unlinkedCards = accounts
    .filter((account) => account.kind === 'credit_card')
    .toSorted(byName)
    .flatMap((card): Forecast['unlinkedCards'] => {
      const payingKind =
        card.paysFromAccountId === null ? undefined : kindOf.get(card.paysFromAccountId)
      if (payingKind === 'savings') return []
      const reason = payingKind === undefined ? 'no_paying_account' : 'paying_account_not_savings'
      return [{ accountId: card.id, name: card.name, reason }]
    })

  const forecast: Forecast = { today, accounts: [], unlinkedCards, stale: [] }
  for (const account of accounts.filter((row) => row.kind === 'savings').toSorted(byName)) {
    const balance = await alertRepository.latestBalance(tenantId, account.id)
    if (balance === undefined) {
      forecast.stale.push({ accountId: account.id, name: account.name, startOn: null })
      continue
    }
    const startOn = balance.asOf
    const accountItems = items.filter((item) => item.accountId === account.id)
    const months = monthSpan(startOn.slice(0, 7)).before
    const [lines, spending] = await Promise.all([
      forecastRepository.listLines(
        tenantId,
        account.id,
        addDays(startOn, -FORECAST_MATCH_DAYS),
        startOn
      ),
      forecastRepository.listEverydayLines(tenantId, account.id, months.from, months.to),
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
      everydayDailyMinor: everydayDaily(spending, accountItems),
      includeEveryday: true,
      events: events.toSorted((a, b) => a.on.localeCompare(b.on)),
    })
    forecast.accounts.push({ accountId: account.id, name: account.name, ...projection })
  }
  return forecast
}
