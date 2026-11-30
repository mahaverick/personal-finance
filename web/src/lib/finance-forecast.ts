/**
 * @file How the Planning page words a schedule, signs an amount, and reads a
 * forecast: the chart's series, the lowest point with or without everyday
 * spending, and the sentences of a warning. Amounts are integer paise.
 */
import { minorToRupees, rupeesToMinor } from '@/lib/finance-budgets'
import { formatInr } from '@/lib/finance-format'
import { formatDay } from '@/lib/finance-holdings'
import type { ExpectedItemFormValues } from '@/schemas/finance-forecast.schemas'
import type {
  AccountForecast,
  ExpectedItem,
  ExpectedItemSchedule,
  ForecastEvent,
  ForecastWarning,
} from '@/types/finance.types'

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/**
 * A day of the month as an ordinal.
 * @param day - 1 to 31.
 * @returns "1st", "2nd", "3rd", "5th", "11th", "22nd".
 */
function ordinal(day: number): string {
  const lastTwo = day % 100
  if (lastTwo >= 11 && lastTwo <= 13) return `${day}th`
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th'
  return `${day}${suffix}`
}

/**
 * A schedule in words.
 * @param schedule - The item's schedule.
 * @returns "monthly, 5th", "every 3 months, 3rd", "yearly, 5 Jan" or "once, 10 Feb 2027".
 */
export function scheduleLabel(schedule: ExpectedItemSchedule): string {
  switch (schedule.kind) {
    case 'monthly':
      return `monthly, ${ordinal(schedule.day)}`
    case 'every_n_months':
      return `every ${schedule.n} months, ${ordinal(schedule.day)}`
    case 'yearly':
      return `yearly, ${schedule.day} ${SHORT_MONTHS[schedule.month - 1] ?? ''}`
    case 'once':
      return `once, ${formatDay(schedule.on)}`
  }
}

/**
 * A balance with its sign in the text, so colour never carries it alone.
 * @param minor - Paise; negative below zero.
 * @returns "₹95,000.00" or "−₹3,200.00".
 */
export function signedInr(minor: number): string {
  return minor < 0 ? `−${formatInr(Math.abs(minor))}` : formatInr(minor)
}

/**
 * An event's amount with its direction: money out is "−₹x", money in "+₹x".
 * @param event - The direction and the amount.
 */
export function eventAmount(event: Pick<ForecastEvent, 'direction' | 'amountMinor'>): string {
  return `${event.direction === 'outflow' ? '−' : '+'}${formatInr(Math.abs(event.amountMinor))}`
}

/**
 * An event's name, marked when it is a guess.
 * @param event - The kind and the name.
 * @returns The name, with " (estimated)" after an estimated card bill.
 */
export function eventName(event: Pick<ForecastEvent, 'kind' | 'name'>): string {
  return event.kind === 'card_bill_estimate' ? `${event.name} (estimated)` : event.name
}

/** One day of the chart: the balance on the dashed stretch before today, or on the solid one after. */
export interface SeriesRow {
  on: string
  /** Set up to and including today, from the day of the balance. */
  estimated: number | null
  /** Set from today on; today carries both so the two lines meet. */
  projected: number | null
}

/**
 * The chart's rows. The days from the last statement up to today are not in
 * any statement yet, so they are the dashed "estimated" series; today and
 * after are the solid one.
 * @param account - The account's forecast.
 * @param today - The day in India now, `YYYY-MM-DD`.
 * @param includeEveryday - Read the balance with everyday spending taken off.
 */
export function seriesFor(
  account: AccountForecast,
  today: string,
  includeEveryday: boolean
): SeriesRow[] {
  const hasEstimatedStretch = account.startOn < today
  return account.days.map((day) => {
    const balance = includeEveryday ? day.balanceMinor : day.balanceWithoutEverydayMinor
    const isEstimated = hasEstimatedStretch && day.on <= today
    const isProjected = !hasEstimatedStretch || day.on >= today
    return {
      on: day.on,
      estimated: isEstimated ? balance : null,
      projected: isProjected ? balance : null,
    }
  })
}

/** The three figures of an account's header line. */
export interface ForecastSummary {
  startMinor: number
  lowestMinor: number
  lowestOn: string
  endMinor: number
}

/**
 * The start, lowest and end balances as the toggle has them. With everyday
 * spending the API's figures stand; without it the series is read again.
 * @param account - The account's forecast.
 * @param includeEveryday - Whether everyday spending is taken off.
 */
export function summaryFor(account: AccountForecast, includeEveryday: boolean): ForecastSummary {
  if (includeEveryday) {
    return {
      startMinor: account.startBalanceMinor,
      lowestMinor: account.lowestMinor,
      lowestOn: account.lowestOn,
      endMinor: account.endMinor,
    }
  }
  let lowest = account.days[0]
  for (const day of account.days) {
    if (
      lowest === undefined ||
      day.balanceWithoutEverydayMinor < lowest.balanceWithoutEverydayMinor
    ) {
      lowest = day
    }
  }
  return {
    startMinor: account.startBalanceMinor,
    lowestMinor: lowest?.balanceWithoutEverydayMinor ?? account.startBalanceMinor,
    lowestOn: lowest?.on ?? account.startOn,
    endMinor: account.days.at(-1)?.balanceWithoutEverydayMinor ?? account.startBalanceMinor,
  }
}

/**
 * The balance right after an event, as the toggle has it. The API's figure
 * already took off everyday spending up to the day before; without it, that
 * much is put back.
 * @param account - The account's forecast.
 * @param event - One of its events.
 * @param includeEveryday - Whether everyday spending is taken off.
 */
export function balanceAfter(
  account: AccountForecast,
  event: ForecastEvent,
  includeEveryday: boolean
): number {
  if (includeEveryday) return event.balanceAfterMinor
  const index = account.days.findIndex((day) => day.on === event.on)
  const day = account.days[index]
  if (day === undefined || index < 1) return event.balanceAfterMinor
  const spentThrough = day.balanceWithoutEverydayMinor - day.balanceMinor
  return event.balanceAfterMinor + spentThrough - account.everydayDailyMinor
}

/**
 * A warning the page shows: the API's two kinds, measured from today, and a
 * dip below zero only in the stretch before today, said in the past tense.
 */
export interface PlanningWarning extends Omit<ForecastWarning, 'kind'> {
  kind: ForecastWarning['kind'] | 'was_below_zero'
}

/**
 * A warning as a sentence.
 * @param warning - The warning.
 * @param account - The account it is about, with the events it names.
 */
export function warningText(warning: PlanningWarning, account: AccountForecast): string {
  const left = signedInr(warning.amountMinor)
  if (warning.kind === 'was_below_zero') {
    return `${account.name} was likely below zero around ${formatDay(warning.on)} (${left}) — not yet in any statement.`
  }
  if (warning.kind === 'below_zero') {
    return `${account.name} goes below zero around ${formatDay(warning.on)} (${left}) — move money before then.`
  }
  const bill = account.events.find(
    (event) =>
      event.on === warning.on &&
      event.cardAccountId === warning.cardAccountId &&
      event.kind !== 'expected'
  )
  if (bill === undefined) {
    return `A card bill due ${formatDay(warning.on)} leaves ${left} in ${account.name} — move money before then.`
  }
  const estimated = bill.kind === 'card_bill_estimate' ? 'estimated, ' : ''
  return `${bill.name} (${estimated}${formatInr(bill.amountMinor)}, due ${formatDay(warning.on)}) leaves ${left} in ${account.name} — move money before then.`
}

/** A short day for a chart's axis: "5 Jan". */
export function shortDay(day: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day)
  const month = match === null ? undefined : SHORT_MONTHS[Number(match[1]) - 1]
  return match === null || month === undefined ? day : `${Number(match[2])} ${month}`
}

/** What `POST /finance/expected-items` takes; `PATCH` takes any of these. */
export interface ExpectedItemBody {
  accountId: string
  name: string
  direction: 'outflow' | 'inflow'
  amountMinor: number
  schedule: ExpectedItemSchedule
  startsOn: string
  endsOn: string | null
}

/**
 * The form's text as the API's body. A one-off item starts and ends on its
 * own day (the API wants it inside its period); a repeating one keeps the
 * typed start and optional end.
 * @param values - The validated form.
 * @returns The body, or null when the amount or a number is not readable.
 */
export function expectedItemBody(values: ExpectedItemFormValues): ExpectedItemBody | null {
  const amountMinor = rupeesToMinor(values.amount)
  if (amountMinor === null) return null
  const day = Number(values.day)
  const schedule: ExpectedItemSchedule | null = {
    monthly: { kind: 'monthly' as const, day },
    every_n_months: { kind: 'every_n_months' as const, n: Number(values.n), day },
    yearly: { kind: 'yearly' as const, month: Number(values.month), day },
    once: { kind: 'once' as const, on: values.on },
  }[values.kind]
  const isOnce = schedule.kind === 'once'
  return {
    accountId: values.accountId,
    name: values.name.trim(),
    direction: values.direction,
    amountMinor,
    schedule,
    startsOn: isOnce ? schedule.on : values.startsOn,
    endsOn: isOnce || values.endsOn === '' ? null : values.endsOn,
  }
}

/**
 * The start a new item offers: its account's balance date, so the stretch
 * from the last statement to today counts it too, or, before an account is
 * chosen or when it has no forecast, the first day of last month.
 * @param today - The day in India now, `YYYY-MM-DD`.
 * @param accountStartOn - The chosen account's forecast start, when known.
 */
export function newItemStart(today: string, accountStartOn: string | undefined): string {
  if (accountStartOn !== undefined) return accountStartOn
  const [year, month] = today.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10)
}

/**
 * The form's starting text for an item, or for a new one.
 * @param item - The item being edited; null for a new one.
 * @param start - The start a new item offers (`newItemStart`).
 */
export function expectedItemFormValues(
  item: ExpectedItem | null,
  start: string
): ExpectedItemFormValues {
  const schedule = item?.schedule
  return {
    name: item?.name ?? '',
    accountId: item?.accountId ?? '',
    direction: item?.direction ?? 'outflow',
    amount: item === null ? '' : minorToRupees(item.amountMinor),
    kind: schedule?.kind ?? 'monthly',
    day: schedule !== undefined && 'day' in schedule ? String(schedule.day) : '',
    n: schedule?.kind === 'every_n_months' ? String(schedule.n) : '',
    month: schedule?.kind === 'yearly' ? String(schedule.month) : '',
    on: schedule?.kind === 'once' ? schedule.on : '',
    startsOn: item?.startsOn ?? start,
    endsOn: item?.endsOn ?? '',
  }
}

/**
 * The warnings for the series being shown, read from today as the shortfall
 * alert reads them, so a card never warns about a shortfall its own figures
 * do not have: `below_zero` on the first day from today whose shown balance
 * is under zero, and `card_bill_not_covered` for each card bill from today
 * whose shown balance after it is under zero. When the balance went below
 * zero only before today (the stretch no statement covers yet), that is a
 * `was_below_zero` note in the past tense instead.
 * @param account - The account's forecast.
 * @param includeEveryday - Whether everyday spending is taken off.
 * @param today - The day in India now, `YYYY-MM-DD`.
 */
export function warningsFor(
  account: AccountForecast,
  includeEveryday: boolean,
  today: string
): PlanningWarning[] {
  const warnings: PlanningWarning[] = []
  /** The shown closing balance of a day. */
  const shown = (day: AccountForecast['days'][number]): number =>
    includeEveryday ? day.balanceMinor : day.balanceWithoutEverydayMinor
  const ahead = account.days.find((day) => day.on >= today && shown(day) < 0)
  const past = account.days.find((day) => day.on < today && shown(day) < 0)
  if (ahead !== undefined) {
    warnings.push({
      kind: 'below_zero',
      on: ahead.on,
      amountMinor: shown(ahead),
      cardAccountId: null,
    })
  } else if (past !== undefined) {
    warnings.push({
      kind: 'was_below_zero',
      on: past.on,
      amountMinor: shown(past),
      cardAccountId: null,
    })
  }
  for (const event of account.events) {
    const left = balanceAfter(account, event, includeEveryday)
    if (event.kind !== 'expected' && event.on >= today && left < 0) {
      warnings.push({
        kind: 'card_bill_not_covered',
        on: event.on,
        amountMinor: left,
        cardAccountId: event.cardAccountId,
      })
    }
  }
  return warnings
}

/**
 * The everyday spending line: how much a day, and how many months of
 * statements it rests on when fewer than the three it is meant to.
 * @param account - The account's forecast.
 * @param includeEveryday - Whether everyday spending is taken off.
 */
export function everydayText(account: AccountForecast, includeEveryday: boolean): string {
  if (!includeEveryday) {
    return 'Everyday spending is not included, so these balances are higher than they are likely to be.'
  }
  const months = account.everydayMonths
  if (months <= 0) {
    return 'No everyday spending is included: there are no statements for the three months before your last statement, so these balances are likely higher than they will be.'
  }
  const daily = `Everyday spending of about ${formatInr(account.everydayDailyMinor)} a day is included`
  if (months >= 3) {
    return `${daily}, worked out from the three months before your last statement.`
  }
  return `${daily}, based on ${months} ${months === 1 ? 'month' : 'months'} of statements: the three months before your last statement are not all uploaded.`
}

/**
 * A key for an event that two same-named events on one day do not share.
 * @param event - The event.
 * @param index - Its place in the account's events.
 */
export function eventKey(event: ForecastEvent, index: number): string {
  return `${event.on}-${event.itemId ?? event.cardAccountId ?? event.name}-${index}`
}
