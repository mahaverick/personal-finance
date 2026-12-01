/**
 * @file The unusual-transaction alert, decided by the daily run only. A debit
 * is judged once, between 3 and 10 days after it was imported (Asia/Kolkata
 * days), so an own-account transfer has time to pair with the other
 * account's statement first and a threshold lowered later never reaches old
 * lines. It must be posted within 60 days of today (so importing a year of
 * statements raises nothing for old lines), sit on a live account, carry no
 * transfer, card payment, refund, interest or fee flag, and not be a line of
 * a confirmed outflow item on its account (the item's merchant, or within
 * 10% of its amount and 5 days of a day it falls on). It alerts when it is
 * - large: at least the household's `largeTransactionMinor`, in-app and by
 *   email; or
 * - to a new merchant: at least `newMerchantMinor`, and no line of the
 *   household names the same normalised merchant in the 365 days before the
 *   line's date, in-app only, and only once the line's own account has
 *   history reaching back 90 days before the line. Of two such lines to one
 *   merchant on one day, only the first alerts.
 * A line that is both is one alert, the large one. The settings are read
 * when the alert is decided; an alert already recorded is never changed.
 *
 * Alerts are `finance_alerts` rows sent by the shared outbox (`sendPending`).
 * The key `unusual:<accountId>:<fingerprint prefix>` holds the line's stable
 * identity, so a re-run, or a statement deleted and imported again, never
 * alerts twice. The notice names the account, the amount and the day, never
 * the merchant or the description, and its in-app notice sends the reader to
 * the Transactions page.
 */
import {
  FINANCE_ALERT_TIME_ZONE,
  UNUSUAL_EXCLUDED_FLAGS,
  UNUSUAL_IMPORT_MAX_AGE_DAYS,
  UNUSUAL_IMPORT_MIN_AGE_DAYS,
  UNUSUAL_NEW_MERCHANT_LOOKBACK_DAYS,
  UNUSUAL_NEW_MERCHANT_MIN_HISTORY_DAYS,
  UNUSUAL_TRANSACTION_RECENT_DAYS,
} from '@/constants/finance.constants'
import type { NewFinanceAlert } from '@/database/models/finance-alert.model'
import {
  FinanceAlertRepository,
  type UnusualCandidate,
} from '@/repositories/finance-alert.repository'
import {
  FinanceExpectedItemRepository,
  type ExpectedItemRow,
} from '@/repositories/finance-expected-item.repository'
import { withTransaction } from '@/services/database.service'
import { sendPending } from '@/services/finance/card-alert.service'
import { isItemAmount, isNearOccurrence } from '@/services/finance/forecast.service'
import { getSettings } from '@/services/finance/settings.service'
import { logger } from '@/services/logger.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { addDays } from '@/utilities/finance-schedule.utilities'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'

const alertRepository = new FinanceAlertRepository()
const itemRepository = new FinanceExpectedItemRepository()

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
 * The dedupe key of a line's alert: `unusual:<accountId>:<fingerprint
 * prefix>`, the prefix being the fingerprint's first 32 hex digits, since
 * the whole key must fit the 100-character column. Unlike the line's id,
 * the fingerprint survives deleting a statement and importing it again.
 * @param line - The line.
 * @returns The key.
 */
function unusualKey(line: UnusualCandidate): string {
  return `unusual:${line.accountId}:${line.fingerprint.slice(0, 32)}`
}

/**
 * Whether a debit is a line of one of its account's confirmed outflow items:
 * it names the item's merchant (both normalised), or its amount is within
 * 10% of the item's and it was posted within 5 days of a day the item falls on.
 * @param items - The account's confirmed outflow items.
 * @param line - The debit.
 * @returns True when the line is an item's.
 */
function isConfirmedItemLine(items: ExpectedItemRow[], line: UnusualCandidate): boolean {
  const merchant = normaliseMerchant(line.merchant)
  return items.some(
    (item) =>
      (item.matchMerchant !== null && normaliseMerchant(item.matchMerchant) === merchant) ||
      (isItemAmount(item, line.amountMinor) && isNearOccurrence(item, line.postedOn))
  )
}

/**
 * The days each normalised merchant appears on, from the household's lines
 * in a window.
 * @param tenantId - The household.
 * @param from - The first day of the window, `YYYY-MM-DD`.
 * @param to - The last day of the window, `YYYY-MM-DD`.
 * @param merchants - The candidate merchants, as stored; only lines that may name one are read.
 * @returns Merchant to the days it was posted.
 */
async function merchantDays(
  tenantId: string,
  from: string,
  to: string,
  merchants: string[]
): Promise<Map<string, string[]>> {
  const days = new Map<string, string[]>()
  const firstWords = [
    ...new Set(
      merchants.map((merchant) =>
        (normaliseMerchant(merchant).split(' ')[0] ?? '').replaceAll(/[^A-Z0-9]/g, '')
      )
    ),
  ]
  // A merchant with no letter or digit is matched by any line.
  const rows = await alertRepository.listMerchantDays(tenantId, from, to, firstWords)
  for (const row of rows) {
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
 * could not send. Every line in the window is decided again, alerted or not,
 * so which of two same-day lines to a new merchant alerts never depends on
 * which run saw them.
 * @param tenantId - The household.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns What it recorded and what is still unsent.
 * @throws {Error} When the transactions or the alerts cannot be read or written.
 */
export async function evaluateUnusualTransactions(
  tenantId: string,
  now: Date
): Promise<UnusualTransactionEvaluation> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const settings = await getSettings(tenantId)
  // The smaller of the two amounts is the floor for any alert.
  const floor = Math.min(settings.newMerchantMinor, settings.largeTransactionMinor)
  const candidates = await alertRepository.listUnusualCandidates(
    tenantId,
    {
      postedFrom: addDays(today, -UNUSUAL_TRANSACTION_RECENT_DAYS),
      importedFrom: addDays(today, -UNUSUAL_IMPORT_MAX_AGE_DAYS),
      importedTo: addDays(today, -UNUSUAL_IMPORT_MIN_AGE_DAYS),
      timeZone: FINANCE_ALERT_TIME_ZONE,
    },
    floor,
    UNUSUAL_EXCLUDED_FLAGS
  )
  const existing = await alertRepository.listExistingKeys(
    tenantId,
    candidates.map((line) => unusualKey(line))
  )
  const confirmed =
    candidates.length === 0 ? [] : await itemRepository.listLive(tenantId, ['confirmed'])
  const items = confirmed.filter((item) => item.direction === 'outflow')
  const lines = candidates.filter(
    (line) =>
      !isConfirmedItemLine(
        items.filter((item) => item.accountId === line.accountId),
        line
      )
  )
  const small = lines.filter((line) => line.amountMinor < settings.largeTransactionMinor)
  const earliest =
    small.length === 0
      ? new Map<string, string>()
      : await alertRepository.listEarliestLineDays(tenantId)
  const history =
    small.length === 0
      ? new Map<string, string[]>()
      : await merchantDays(
          tenantId,
          addDays(small[0]!.postedOn, -UNUSUAL_NEW_MERCHANT_LOOKBACK_DAYS),
          today,
          small.map((line) => line.merchant)
        )
  // Merchant and day of each line already found to alert, so a second line that day is not "new".
  const alerted = new Set<string>()
  const rows: NewFinanceAlert[] = []
  for (const line of lines) {
    const merchant = normaliseMerchant(line.merchant)
    const claim = `${line.postedOn}|${merchant}`
    const isLarge = line.amountMinor >= settings.largeTransactionMinor
    if (!isLarge) {
      // With under 90 days of history on its account before the line, every merchant looks new.
      const first = earliest.get(line.accountId)
      if (
        first === undefined ||
        first > addDays(line.postedOn, -UNUSUAL_NEW_MERCHANT_MIN_HISTORY_DAYS)
      ) {
        continue
      }
      const from = addDays(line.postedOn, -UNUSUAL_NEW_MERCHANT_LOOKBACK_DAYS)
      const seen = history.get(merchant)?.some((day) => day >= from && day < line.postedOn)
      if (seen === true || alerted.has(claim)) continue
    }
    alerted.add(claim)
    if (existing.has(unusualKey(line))) continue
    rows.push({
      tenantId,
      kind: 'unusual_transaction',
      dedupeKey: unusualKey(line),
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
 * The daily run: evaluate every household with a debit imported in the last 10 days. A household
 * that throws is logged and the others still run.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns How many households were evaluated.
 * @throws {UnusualTransactionAlertsIncompleteError} When a household threw or kept an unsent alert, so the job retries.
 */
export async function runUnusualTransactionAlerts(now: Date): Promise<{ households: number }> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const tenantIds = await alertRepository.listTenantIdsWithRecentImports(
    addDays(today, -UNUSUAL_IMPORT_MAX_AGE_DAYS),
    FINANCE_ALERT_TIME_ZONE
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
