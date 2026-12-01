/**
 * @file The statement-overdue alert. A live savings account or credit card
 * with statement reminders on (`statementRemindersEnabled`, the default) and
 * at least one imported statement (status imported or needs_review) is
 * overdue when today is later than its latest statement's last day plus the
 * rule: for a credit card 38 days (a 31-day cycle and 7 days for the bill to
 * arrive), for a savings account the household's `statementOverdueDays`.
 * Other kinds of account, an account with reminders off and an account with
 * no statement (the Accounts page shows it empty) are never overdue.
 *
 * Alerts are `finance_alerts` rows sent by the shared outbox (`sendPending`),
 * in-app and by email to every active member. The key
 * `statement-overdue:<accountId>:<YYYY-MM>` holds the account and the month,
 * so the daily run alerts once per account per month. It runs daily only. The
 * notice names the account and a day, never a merchant.
 */
import { CARD_STATEMENT_OVERDUE_DAYS, FINANCE_ALERT_TIME_ZONE } from '@/constants/finance.constants'
import type { FinanceAccountKind } from '@/constants/finance.constants'
import type { NewFinanceAlert } from '@/database/models/finance-alert.model'
import { FinanceAlertRepository } from '@/repositories/finance-alert.repository'
import { withTransaction } from '@/services/database.service'
import { sendPending } from '@/services/finance/card-alert.service'
import { getSettings } from '@/services/finance/settings.service'
import { logger } from '@/services/logger.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { addDays } from '@/utilities/finance-schedule.utilities'

const alertRepository = new FinanceAlertRepository()

/**
 * Thrown by the daily run when a household could not be evaluated or one of
 * its alerts is still unsent, so the job retries. Its message names a count
 * only: a failed job keeps its message for a week.
 */
class StatementOverdueAlertsIncompleteError extends Error {
  /**
   * @param households - How many households did not finish.
   */
  constructor(households: number) {
    super(`Statement overdue alerts did not finish for ${String(households)} households.`)
    this.name = 'StatementOverdueAlertsIncompleteError'
  }
}

/**
 * An account whose latest statement is older than the rule allows.
 */
export interface OverdueAccount {
  accountId: string
  name: string
  kind: FinanceAccountKind
  /**
   * The last day of the account's latest imported statement, `YYYY-MM-DD`.
   */
  latestPeriodEnd: string
  /**
   * The first day the account counted as overdue, `YYYY-MM-DD`.
   */
  dueSince: string
}

/**
 * The household's savings accounts and cards with reminders on whose latest
 * imported statement is overdue on a day: today later than the statement's
 * last day plus 38 days for a credit card, or plus the household's
 * `statementOverdueDays` for a savings account.
 * @param tenantId - The household.
 * @param today - The day, `YYYY-MM-DD` (the household's Asia/Kolkata day).
 * @returns The overdue accounts, by name.
 */
export async function overdueAccounts(tenantId: string, today: string): Promise<OverdueAccount[]> {
  const ends = await alertRepository.listLatestStatementEnds(tenantId)
  if (ends.length === 0) return []
  const { statementOverdueDays } = await getSettings(tenantId)
  const overdue: OverdueAccount[] = []
  for (const end of ends) {
    const allowed = end.kind === 'credit_card' ? CARD_STATEMENT_OVERDUE_DAYS : statementOverdueDays
    const dueSince = addDays(end.periodEnd, allowed + 1)
    if (today < dueSince) continue
    overdue.push({
      accountId: end.accountId,
      name: end.name,
      kind: end.kind,
      latestPeriodEnd: end.periodEnd,
      dueSince,
    })
  }
  return overdue
}

/**
 * What one household's evaluation did.
 */
export interface StatementOverdueEvaluation {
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
 * Decide and send one household's statement-overdue alerts as of an instant,
 * after first queueing any alert an earlier evaluation recorded but could not
 * send.
 * @param tenantId - The household.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns What it recorded and what is still unsent.
 * @throws {Error} When the statements or the alerts cannot be read or written.
 */
export async function evaluateStatementOverdueAlerts(
  tenantId: string,
  now: Date
): Promise<StatementOverdueEvaluation> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const month = today.slice(0, 7)
  const accounts = await overdueAccounts(tenantId, today)
  const keys = accounts.length === 0 ? new Set<string>() : await alertRepository.listKeys(tenantId)
  const rows: NewFinanceAlert[] = []
  for (const account of accounts) {
    const dedupeKey = `statement-overdue:${account.accountId}:${month}`
    if (keys.has(dedupeKey)) continue
    rows.push({
      tenantId,
      kind: 'statement_overdue',
      dedupeKey,
      accountId: account.accountId,
      details: { accountName: account.name, latestPeriodEnd: account.latestPeriodEnd },
      isEmailed: true,
    })
  }
  const inserted =
    rows.length === 0 ? [] : await withTransaction((tx) => alertRepository.insertNew(rows, tx))
  const pending = await sendPending(tenantId, now)
  return { recorded: inserted.length, pending }
}

/**
 * The daily run: evaluate every household with an imported statement. A
 * household that throws is logged and the others still run.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns How many households were evaluated.
 * @throws {StatementOverdueAlertsIncompleteError} When a household threw or kept an unsent alert, so the job retries.
 */
export async function runStatementOverdueAlerts(now: Date): Promise<{ households: number }> {
  const tenantIds = await alertRepository.listTenantIdsWithStatements()
  let incomplete = 0
  for (const tenantId of tenantIds) {
    try {
      const evaluation = await evaluateStatementOverdueAlerts(tenantId, now)
      if (evaluation.pending > 0) incomplete += 1
    } catch (error) {
      incomplete += 1
      logger.error('Statement overdue alerts for a household did not finish', { error, tenantId })
    }
  }
  if (incomplete > 0) throw new StatementOverdueAlertsIncompleteError(incomplete)
  return { households: tenantIds.length }
}
