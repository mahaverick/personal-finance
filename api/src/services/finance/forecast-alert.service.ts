/**
 * @file The forecast shortfall alert. A savings account whose forecast, with
 * everyday spending, closes below zero on any day from today to today plus
 * 30 (inclusive) alerts once per account and calendar month, in-app and by
 * email, to every active member. The notice names the account, the first day
 * the balance is below zero and the balance then (an account whose balance
 * is more than 60 days old never alerts), never a merchant or an
 * item. Accounts with no known balance have no forecast and never alert.
 * Until the forecast has income nothing alerts: not for any account while
 * no savings account has a confirmed inflow item, and not for an account
 * with a suggested inflow item of at least ₹10,000, suggested within the
 * last 30 days, still waiting (a smaller or older one does not hold it back).
 *
 * Alerts are `finance_alerts` rows sent by the shared outbox (`sendPending`).
 * The key `forecast-short:<accountId>:<YYYY-MM>` holds the account and the
 * month, so fixing the balance and falling short again in the same month
 * does not alert twice.
 */
import {
  FINANCE_ALERT_TIME_ZONE,
  FORECAST_ALERT_DAYS,
  FORECAST_ALERT_MAX_BALANCE_AGE_DAYS,
} from '@/constants/finance.constants'
import type { NewFinanceAlert } from '@/database/models/finance-alert.model'
import { FinanceAlertRepository } from '@/repositories/finance-alert.repository'
import { withTransaction } from '@/services/database.service'
import { sendPending } from '@/services/finance/card-alert.service'
import { getForecast, getIncomeState } from '@/services/finance/forecast.service'
import { logger } from '@/services/logger.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { addDays } from '@/utilities/finance-schedule.utilities'

const alertRepository = new FinanceAlertRepository()

/**
 * Thrown by the daily run when a household could not be evaluated or one of
 * its alerts is still unsent, so the job retries. Its message names a count
 * only: a failed job keeps its message for a week.
 */
class ForecastAlertsIncompleteError extends Error {
  /**
   * @param households - How many households did not finish.
   */
  constructor(households: number) {
    super(`Forecast alerts did not finish for ${String(households)} households.`)
    this.name = 'ForecastAlertsIncompleteError'
  }
}

/**
 * What one household's evaluation did.
 */
export interface ForecastAlertEvaluation {
  /**
   * The alerts recorded by this evaluation.
   */
  recorded: number
  /**
   * The household's alerts still unsent when it ended.
   */
  pending: number
}

/**
 * Decide and send one household's forecast shortfall alerts as of an
 * instant, after first queueing any alert an earlier evaluation recorded
 * but could not send.
 * @param tenantId - The household.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns What it recorded and what is still unsent.
 * @throws {Error} When the forecast or the alerts cannot be read or written.
 */
export async function evaluateForecastAlerts(
  tenantId: string,
  now: Date
): Promise<ForecastAlertEvaluation> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const month = today.slice(0, 7)
  const keys = await alertRepository.listKeys(tenantId)
  const rows: NewFinanceAlert[] = []
  const hasSavings = await alertRepository.hasLiveSavings(tenantId)
  const forecast = hasSavings ? await getForecast(tenantId, today, FORECAST_ALERT_DAYS) : null
  // No alerts while the forecast is known to lack income (spec 6.4).
  const income = hasSavings ? await getIncomeState(tenantId, today) : null
  const accounts = income?.status === 'none_confirmed' ? [] : (forecast?.accounts ?? [])
  const lastDay = addDays(today, FORECAST_ALERT_DAYS)
  const oldestBalance = addDays(today, -FORECAST_ALERT_MAX_BALANCE_AGE_DAYS)
  for (const account of accounts) {
    const dedupeKey = `forecast-short:${account.accountId}:${month}`
    // A balance too old to warn by email is shown on the page only.
    if (account.startOn < oldestBalance || keys.has(dedupeKey)) continue
    if (income?.suggestedAccountIds.has(account.accountId) === true) continue
    // The window is today to today + 30, not the balance date onwards.
    const below = account.days.find(
      (day) => day.on >= today && day.on <= lastDay && day.balanceMinor < 0
    )
    if (below === undefined) continue
    rows.push({
      tenantId,
      kind: 'forecast_shortfall',
      dedupeKey,
      accountId: account.accountId,
      details: { accountName: account.name, on: below.on, amountMinor: below.balanceMinor },
      isEmailed: true,
    })
  }
  const inserted =
    rows.length === 0 ? [] : await withTransaction((tx) => alertRepository.insertNew(rows, tx))
  const recorded = inserted.length
  const pending = await sendPending(tenantId, now)
  return { recorded, pending }
}

/**
 * Evaluate the household's forecast alerts now, after a change to its
 * transactions. Never throws: the change is stored, and the daily run
 * decides and sends whatever this misses.
 * @param tenantId - The household.
 */
export async function evaluateForecastAlertsQuietly(tenantId: string): Promise<void> {
  try {
    await evaluateForecastAlerts(tenantId, new Date())
  } catch (error) {
    logger.error('The forecast alerts could not be decided', { error, tenantId })
  }
}

/**
 * The daily run: evaluate every household with a live savings account. A
 * household that throws is logged and the others still run.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns How many households were evaluated.
 * @throws {ForecastAlertsIncompleteError} When a household threw or kept an unsent alert, so the job retries.
 */
export async function runForecastAlerts(now: Date): Promise<{ households: number }> {
  const tenantIds = await alertRepository.listTenantIdsWithSavings()
  let incomplete = 0
  for (const tenantId of tenantIds) {
    try {
      const evaluation = await evaluateForecastAlerts(tenantId, now)
      if (evaluation.pending > 0) incomplete += 1
    } catch (error) {
      incomplete += 1
      logger.error('Forecast alerts for a household did not finish', { error, tenantId })
    }
  }
  if (incomplete > 0) throw new ForecastAlertsIncompleteError(incomplete)
  return { households: tenantIds.length }
}
