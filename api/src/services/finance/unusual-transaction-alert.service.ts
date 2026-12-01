/**
 * @file The unusual-transaction alert. A debit posted within the last 30
 * days of today (so importing a year of statements raises nothing for old
 * lines) on a live account, not flagged transfer, card payment, refund,
 * interest or fee, alerts when it is
 * - large: at least the household's `largeTransactionMinor`, in-app and by
 *   email; or
 * - to a new merchant: at least `newMerchantMinor`, and no line of the
 *   household names the same normalised merchant in the 365 days before the
 *   line's date, in-app only.
 * A line that is both is one alert, the large one. The settings are read
 * when the alert is decided; an alert already recorded is never changed.
 *
 * Alerts are `finance_alerts` rows sent by the shared outbox (`sendPending`).
 * The key `unusual:<transactionId>` holds the line, so a re-run never alerts
 * twice. The notice names the account, the amount and the day, never the
 * merchant or the description, and its in-app notice sends the reader to the
 * Transactions page.
 */
import {
  FINANCE_ALERT_TIME_ZONE,
  UNUSUAL_EXCLUDED_FLAGS,
  UNUSUAL_NEW_MERCHANT_LOOKBACK_DAYS,
  UNUSUAL_TRANSACTION_RECENT_DAYS,
} from '@/constants/finance.constants'
import type { NewFinanceAlert } from '@/database/models/finance-alert.model'
import { FinanceAlertRepository } from '@/repositories/finance-alert.repository'
import { withTransaction } from '@/services/database.service'
import { sendPending } from '@/services/finance/card-alert.service'
import { getSettings } from '@/services/finance/settings.service'
import { logger } from '@/services/logger.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { addDays } from '@/utilities/finance-schedule.utilities'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'

const alertRepository = new FinanceAlertRepository()

/**
 * Thrown by the daily run when a household could not be evaluated or one of
 * its alerts is still unsent, so the job retries. Its message names a count
 * only: a failed job keeps its message for a week.
 */
class UnusualTransactionAlertsIncompleteError extends Error {
  /**
   * @param households - How many households did not finish.
   */
  constructor(households: number) {
    super(`Unusual transaction alerts did not finish for ${String(households)} households.`)
    this.name = 'UnusualTransactionAlertsIncompleteError'
  }
}

/**
 * What one household's evaluation did.
 */
export interface UnusualTransactionEvaluation {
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
 * The days each normalised merchant appears on, from the household's lines
 * in a window.
 * @param tenantId - The household.
 * @param from - The first day of the window, `YYYY-MM-DD`.
 * @param to - The last day of the window, `YYYY-MM-DD`.
 * @returns Merchant to the days it was posted.
 */
async function merchantDays(
  tenantId: string,
  from: string,
  to: string
): Promise<Map<string, string[]>> {
  const days = new Map<string, string[]>()
  for (const row of await alertRepository.listMerchantDays(tenantId, from, to)) {
    const merchant = normaliseMerchant(row.merchant)
    const seen = days.get(merchant)
    if (seen === undefined) days.set(merchant, [row.postedOn])
    else seen.push(row.postedOn)
  }
  return days
}

/**
 * Decide and send one household's unusual-transaction alerts as of an
 * instant, after first queueing any alert an earlier evaluation recorded but
 * could not send.
 * @param tenantId - The household.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @param transactionIds - Only these lines (a reconcile pass's new lines); every recent debit when omitted.
 * @returns What it recorded and what is still unsent.
 * @throws {Error} When the transactions or the alerts cannot be read or written.
 */
export async function evaluateUnusualTransactions(
  tenantId: string,
  now: Date,
  transactionIds?: string[]
): Promise<UnusualTransactionEvaluation> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const since = addDays(today, -UNUSUAL_TRANSACTION_RECENT_DAYS)
  const settings = await getSettings(tenantId)
  // The new-merchant amount is never above the large one, so it is the floor.
  const candidates = await alertRepository.listUnusualCandidates(
    tenantId,
    since,
    settings.newMerchantMinor,
    UNUSUAL_EXCLUDED_FLAGS,
    transactionIds
  )
  const keys =
    candidates.length === 0 ? new Set<string>() : await alertRepository.listKeys(tenantId)
  const fresh = candidates.filter((line) => !keys.has(`unusual:${line.id}`))
  const rows: NewFinanceAlert[] = []
  const needsHistory = fresh.some((line) => line.amountMinor < settings.largeTransactionMinor)
  const history = needsHistory
    ? await merchantDays(
        tenantId,
        addDays(fresh[0]!.postedOn, -UNUSUAL_NEW_MERCHANT_LOOKBACK_DAYS),
        today
      )
    : new Map<string, string[]>()
  for (const line of fresh) {
    const isLarge = line.amountMinor >= settings.largeTransactionMinor
    if (!isLarge) {
      const earliest = addDays(line.postedOn, -UNUSUAL_NEW_MERCHANT_LOOKBACK_DAYS)
      const seen = history
        .get(normaliseMerchant(line.merchant))
        ?.some((day) => day >= earliest && day < line.postedOn)
      if (seen === true) continue
    }
    rows.push({
      tenantId,
      kind: 'unusual_transaction',
      dedupeKey: `unusual:${line.id}`,
      accountId: line.accountId,
      details: {
        accountName: line.accountName,
        postedOn: line.postedOn,
        amountMinor: line.amountMinor,
        reason: isLarge ? 'large' : 'new_merchant',
      },
      isEmailed: isLarge,
    })
  }
  const inserted =
    rows.length === 0 ? [] : await withTransaction((tx) => alertRepository.insertNew(rows, tx))
  const pending = await sendPending(tenantId, now)
  return { recorded: inserted.length, pending }
}

/**
 * Evaluate the household's unusual-transaction alerts now, after a change to
 * its transactions. Never throws: the change is stored, and the daily run
 * decides and sends whatever this misses.
 * @param tenantId - The household.
 * @param transactionIds - The lines the pass stored, or undefined to read every recent debit.
 */
export async function evaluateUnusualTransactionsQuietly(
  tenantId: string,
  transactionIds?: string[]
): Promise<void> {
  try {
    await evaluateUnusualTransactions(tenantId, new Date(), transactionIds)
  } catch (error) {
    logger.error('The unusual transaction alerts could not be decided', { error, tenantId })
  }
}

/**
 * The daily run: evaluate every household with a recent debit. A household
 * that throws is logged and the others still run.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns How many households were evaluated.
 * @throws {UnusualTransactionAlertsIncompleteError} When a household threw or kept an unsent alert, so the job retries.
 */
export async function runUnusualTransactionAlerts(now: Date): Promise<{ households: number }> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const tenantIds = await alertRepository.listTenantIdsWithRecentDebits(
    addDays(today, -UNUSUAL_TRANSACTION_RECENT_DAYS)
  )
  let incomplete = 0
  for (const tenantId of tenantIds) {
    try {
      const evaluation = await evaluateUnusualTransactions(tenantId, now)
      if (evaluation.pending > 0) incomplete += 1
    } catch (error) {
      incomplete += 1
      logger.error('Unusual transaction alerts for a household did not finish', { error, tenantId })
    }
  }
  if (incomplete > 0) throw new UnusualTransactionAlertsIncompleteError(incomplete)
  return { households: tenantIds.length }
}
