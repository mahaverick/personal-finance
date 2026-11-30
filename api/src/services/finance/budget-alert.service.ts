/**
 * @file The budget and spend-target alerts. A budget alerts once per month
 * and threshold: a warning when the month's spending reaches its warning
 * percentage, an exceeded alert when it reaches the amount (which replaces
 * the warning when both are crossed at once, and which no later warning
 * follows). Only the current month and the previous one alert, since a late
 * statement can push last month over. A spend target alerts once per
 * calendar month while it is behind pace and once when it is reached;
 * outside its period it never alerts as behind.
 *
 * Decisions use integers only (`spent * 100 >= amount * warnPct`); the
 * displayed percentage plays no part. Re-categorising a line, or raising a
 * budget's amount, after an alert never alerts again: the dedupe key holds
 * the budget, the month and the threshold.
 *
 * Alerts are `finance_alerts` rows like the card alerts and are sent by the
 * same outbox (`sendPending`), to every active member: a warning and a
 * reached notice in-app only, an exceeded and a behind notice in-app and by
 * email. A notice names the category, person or target, rupee amounts,
 * percentages and months, never a merchant or a description.
 */
import { FINANCE_ALERT_TIME_ZONE, type FinanceBudgetAlertKind } from '@/constants/finance.constants'
import type { NewFinanceAlert } from '@/database/models/finance-alert.model'
import { FinanceAlertRepository } from '@/repositories/finance-alert.repository'
import { withTransaction } from '@/services/database.service'
import { budgetProgress } from '@/services/finance/budget.service'
import { sendPending } from '@/services/finance/card-alert.service'
import { targetProgress } from '@/services/finance/spend-target.service'
import { logger } from '@/services/logger.service'
import type { BudgetAlertFacts } from '@/templates/email/finance-budget-alert.template'
import { isoDayInZone } from '@/utilities/date-text.utilities'

const alertRepository = new FinanceAlertRepository()

/**
 * Thrown by the daily run when a household could not be evaluated or one of
 * its alerts is still unsent, so the job retries. Its message names a count
 * only: a failed job keeps its message for a week.
 */
class BudgetAlertsIncompleteError extends Error {
  /**
   * @param households - How many households did not finish.
   */
  constructor(households: number) {
    super(`Budget alerts did not finish for ${String(households)} households.`)
    this.name = 'BudgetAlertsIncompleteError'
  }
}

/**
 * What one household's evaluation did.
 */
export interface BudgetAlertEvaluation {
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
 * An alert about to be recorded.
 */
interface Candidate {
  kind: FinanceBudgetAlertKind
  dedupeKey: string
  accountId: string | null
  facts: BudgetAlertFacts
  isEmailed: boolean
}

/**
 * The month before another.
 * @param month - `YYYY-MM`.
 * @returns `YYYY-MM`.
 */
function previousMonth(month: string): string {
  const [year, number] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7)
}

/**
 * The budget alerts that hold now and are not recorded yet, for one month.
 * @param tenantId - The household.
 * @param month - `YYYY-MM`.
 * @param today - Today, `YYYY-MM-DD` (Asia/Kolkata).
 * @param keys - The household's dedupe keys.
 * @param createdAt - When each budget was created.
 * @returns The alerts.
 */
async function decideBudgets(
  tenantId: string,
  month: string,
  today: string,
  keys: ReadonlySet<string>,
  createdAt: ReadonlyMap<string, Date>
): Promise<Candidate[]> {
  const candidates: Candidate[] = []
  const [year, number] = month.split('-').map(Number) as [number, number]
  const lastDay = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10)
  for (const budget of await budgetProgress(tenantId, month, today)) {
    // A budget made after the month ended never alerts about it.
    const created = createdAt.get(budget.id)
    if (created !== undefined && isoDayInZone(created, FINANCE_ALERT_TIME_ZONE) > lastDay) continue
    const warnKey = `budget-warn:${budget.id}:${month}`
    const overKey = `budget-over:${budget.id}:${month}`
    const facts = {
      categoryName: budget.categoryName,
      memberName: budget.memberName,
      amountMinor: budget.amountMinor,
      spentMinor: budget.spentMinor,
      month,
    }
    if (budget.spentMinor >= budget.amountMinor) {
      if (!keys.has(overKey)) {
        candidates.push({
          kind: 'budget_exceeded',
          dedupeKey: overKey,
          accountId: null,
          facts: { kind: 'budget_exceeded', ...facts },
          isEmailed: true,
        })
      }
    } else if (
      budget.spentMinor * 100 >= budget.amountMinor * budget.warnPct &&
      !keys.has(warnKey) &&
      !keys.has(overKey)
    ) {
      candidates.push({
        kind: 'budget_warning',
        dedupeKey: warnKey,
        accountId: null,
        facts: { kind: 'budget_warning', ...facts },
        isEmailed: false,
      })
    }
  }
  return candidates
}

/**
 * The spend-target alerts that hold now and are not recorded yet. A target
 * whose account has no imported statement inside the period has no pace yet,
 * so it is never reported behind.
 * @param tenantId - The household.
 * @param today - Today, `YYYY-MM-DD`.
 * @param keys - The household's dedupe keys.
 * @returns The alerts.
 */
async function decideTargets(
  tenantId: string,
  today: string,
  keys: ReadonlySet<string>
): Promise<Candidate[]> {
  const candidates: Candidate[] = []
  const month = today.slice(0, 7)
  for (const target of await targetProgress(tenantId, today)) {
    const behindKey = `target-behind:${target.id}:${month}`
    const reachedKey = `target-reached:${target.id}`
    // Without a statement inside the period there is no pace to judge: no behind alert.
    if (target.status === 'behind' && target.hasPeriodData && !keys.has(behindKey)) {
      candidates.push({
        kind: 'spend_target_behind',
        dedupeKey: behindKey,
        accountId: target.accountId,
        facts: {
          kind: 'spend_target_behind',
          name: target.name,
          amountMinor: target.amountMinor,
          spentMinor: target.spentMinor,
          requiredMonthlyMinor: target.requiredMonthlyMinor ?? 0,
          recentMonthlyMinor: target.recentMonthlyMinor,
          endsOn: target.endsOn,
        },
        isEmailed: true,
      })
    } else if (target.status === 'reached' && !keys.has(reachedKey)) {
      candidates.push({
        kind: 'spend_target_reached',
        dedupeKey: reachedKey,
        accountId: target.accountId,
        facts: { kind: 'spend_target_reached', name: target.name, amountMinor: target.amountMinor },
        isEmailed: false,
      })
    }
  }
  return candidates
}

/**
 * Record alerts in one transaction; a key the household already holds is skipped.
 * @param tenantId - The household.
 * @param candidates - The alerts.
 * @returns How many were recorded.
 */
async function record(tenantId: string, candidates: Candidate[]): Promise<number> {
  if (candidates.length === 0) return 0
  const rows: NewFinanceAlert[] = candidates.map((candidate) => {
    const { kind: _kind, ...figures } = candidate.facts
    return {
      tenantId,
      kind: candidate.kind,
      dedupeKey: candidate.dedupeKey,
      accountId: candidate.accountId,
      details: figures,
      isEmailed: candidate.isEmailed,
    }
  })
  const inserted = await withTransaction((tx) => alertRepository.insertNew(rows, tx))
  return inserted.length
}

/**
 * Decide and send one household's budget and spend-target alerts as of an
 * instant, after first queueing any alert an earlier evaluation recorded
 * but could not send.
 * @param tenantId - The household.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns What it recorded and what is still unsent.
 * @throws {Error} When the household's budgets, targets or alerts cannot be read or written.
 */
export async function evaluateBudgetAlerts(
  tenantId: string,
  now: Date
): Promise<BudgetAlertEvaluation> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const month = today.slice(0, 7)
  const keys = await alertRepository.listKeys(tenantId)
  const createdAt = await alertRepository.budgetCreatedAt(tenantId)
  const candidates = [
    ...(await decideBudgets(tenantId, month, today, keys, createdAt)),
    ...(await decideBudgets(tenantId, previousMonth(month), today, keys, createdAt)),
    ...(await decideTargets(tenantId, today, keys)),
  ]
  const recorded = await record(tenantId, candidates)
  const pending = await sendPending(tenantId, now)
  return { recorded, pending }
}

/**
 * Evaluate the household's budget alerts now, after a change to its
 * transactions. Never throws: the change is stored, and the daily run
 * decides and sends whatever this misses.
 * @param tenantId - The household.
 */
export async function evaluateBudgetAlertsQuietly(tenantId: string): Promise<void> {
  try {
    await evaluateBudgetAlerts(tenantId, new Date())
  } catch (error) {
    logger.error('The budget alerts could not be decided', { error, tenantId })
  }
}

/**
 * The daily run: evaluate every household with a live budget or spend
 * target. A household that throws is logged and the others still run.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns How many households were evaluated.
 * @throws {BudgetAlertsIncompleteError} When a household threw or kept an unsent alert, so the job retries.
 */
export async function runBudgetAlerts(now: Date): Promise<{ households: number }> {
  const tenantIds = await alertRepository.listTenantIdsWithBudgetsOrTargets()
  let incomplete = 0
  for (const tenantId of tenantIds) {
    try {
      const evaluation = await evaluateBudgetAlerts(tenantId, now)
      if (evaluation.pending > 0) incomplete += 1
    } catch (error) {
      incomplete += 1
      logger.error('Budget alerts for a household did not finish', { error, tenantId })
    }
  }
  if (incomplete > 0) throw new BudgetAlertsIncompleteError(incomplete)
  return { households: tenantIds.length }
}
