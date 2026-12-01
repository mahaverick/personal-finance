/**
 * @file The card-bill alerts: interest charged on a statement, a bill not
 * paid in full by its due date, a bill larger than the paying account's
 * last known balance, and a bill due within five days. Each fires once per
 * statement and reaches every active member of the household, in-app and by
 * email, or in-app only for a statement already past due when it was read
 * (a backfill; for a part payment, one found more than ten days late).
 *
 * Delivery is an outbox. An evaluation inserts the alert's `finance_alerts`
 * row in a transaction (`ON CONFLICT DO NOTHING` on the household and its
 * dedupe key, so a rerun or a concurrent run records it once). After the
 * commit, every alert whose `notifiedAt` is still null has one notice per
 * member queued, each under a job id and dedupe key built from the alert and
 * the member, and only then is `notifiedAt` set. A queue failure leaves the
 * row pending, and the next evaluation of the household queues it again;
 * the fixed keys make a repeat add nothing the member already has.
 *
 * Days are Asia/Kolkata calendar days. "Paid" is what reached the bill after
 * the statement date and up to the due date: the card's credits flagged
 * `transfer`, plus the paying account's `card_payment` debits not already
 * paired with a card's credit, so no payment counts twice. The part-payment
 * check waits until those are known: a later statement of the card, or the
 * paying account's lines, reach the due date. It emails only when it is
 * found within `PARTIAL_PAYMENT_EMAIL_DAYS` of the due date. A notice
 * states amounts, dates and account names with their last four digits,
 * never a transaction, a merchant or a full number; no log carries an amount.
 */
import {
  CARD_ALERT_DAYS_AHEAD,
  CARD_DUE_FALLBACK_DAYS,
  FINANCE_ALERT_TIME_ZONE,
  PARTIAL_PAYMENT_EMAIL_DAYS,
  FINANCE_BUDGET_ALERT_KINDS,
  FINANCE_FORECAST_ALERT_KINDS,
  FINANCE_STATEMENT_ALERT_KINDS,
  FINANCE_UNUSUAL_ALERT_KINDS,
  type FinanceAlertKind,
  type FinanceCardAlertKind,
} from '@/constants/finance.constants'
import type { NotificationType } from '@/constants/notification.constants'
import type { FinanceAlert, NewFinanceAlert } from '@/database/models/finance-alert.model'
import { addNotificationJob } from '@/jobs/notification.job'
import {
  FinanceAlertRepository,
  type CardStatementRow,
} from '@/repositories/finance-alert.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { withTransaction } from '@/services/database.service'
import { amountIn, dueDateIn, paidTowards } from '@/services/finance/card-bill.service'
import { appNameFor, MISSING_FIRST_NAME_FALLBACK } from '@/services/frontend-links.service'
import { logger } from '@/services/logger.service'
import {
  budgetAlertCopy,
  type BudgetAlertFacts,
} from '@/templates/email/finance-budget-alert.template'
import {
  cardAlertCopy,
  FINANCE_CARD_ALERT_TEMPLATE_KEY,
  type CardAlertCopy,
  type CardAlertFacts,
} from '@/templates/email/finance-card-alert.template'
import {
  forecastAlertCopy,
  type ForecastAlertFacts,
} from '@/templates/email/finance-forecast-alert.template'
import {
  statementOverdueAlertCopy,
  type StatementOverdueAlertFacts,
} from '@/templates/email/finance-statement-overdue-alert.template'
import {
  unusualTransactionAlertCopy,
  type UnusualTransactionAlertFacts,
} from '@/templates/email/finance-unusual-transaction-alert.template'

const alertRepository = new FinanceAlertRepository()
const membershipRepository = new UserMembershipRepository()
const tenantRepository = new TenantRepository()

const DAY_MS = 86_400_000

/**
 * The prefix of each alert's dedupe key, followed by the statement id.
 */
const KEY_PREFIXES: Record<FinanceCardAlertKind, string> = {
  card_interest_charged: 'interest',
  card_partial_payment: 'partial',
  card_bill_exceeds_balance: 'shortfall',
  card_bill_due: 'due',
}

/**
 * The notification type each alert is sent as.
 */
const NOTIFICATION_TYPE_OF: Record<FinanceAlertKind, NotificationType> = {
  card_interest_charged: 'finance_card_interest_charged',
  card_partial_payment: 'finance_card_partial_payment',
  card_bill_exceeds_balance: 'finance_card_bill_exceeds_balance',
  card_bill_due: 'finance_card_bill_due',
  budget_warning: 'finance_budget_warning',
  budget_exceeded: 'finance_budget_exceeded',
  spend_target_behind: 'finance_spend_target_behind',
  spend_target_reached: 'finance_spend_target_reached',
  forecast_shortfall: 'finance_forecast_shortfall',
  statement_overdue: 'finance_statement_overdue',
  unusual_transaction: 'finance_unusual_transaction',
}

/**
 * Thrown by the daily run when a household could not be evaluated or one of
 * its alerts is still unsent, so the job retries. Its message names a count
 * only: a failed job keeps its message for a week.
 */
class CardAlertsIncompleteError extends Error {
  /**
   * @param households - How many households did not finish.
   */
  constructor(households: number) {
    super(`Card alerts did not finish for ${String(households)} households.`)
    this.name = 'CardAlertsIncompleteError'
  }
}

/**
 * What one household's evaluation did.
 */
export interface CardAlertEvaluation {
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
 * Limit an evaluation to one statement's alerts of some kinds.
 */
interface EvaluationScope {
  statementId: string
  kinds: readonly FinanceCardAlertKind[]
}

/**
 * The day an instant falls on in the household's time zone.
 * @param now - The instant.
 * @returns `YYYY-MM-DD`.
 */
function dayOf(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: FINANCE_ALERT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  /**
   * One part of the formatted day.
   * @param type - The part.
   * @returns Its digits.
   */
  const part = (type: 'year' | 'month' | 'day'): string =>
    parts.find((entry) => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/**
 * A calendar day moved by whole days.
 * @param day - `YYYY-MM-DD`.
 * @param days - How many days to add; negative moves back.
 * @returns `YYYY-MM-DD`.
 */
function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/**
 * The whole days from one calendar day to another.
 * @param from - `YYYY-MM-DD`.
 * @param to - `YYYY-MM-DD`.
 * @returns Positive when `to` is later.
 */
function daysFrom(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

/**
 * Whether a statement was already past due when it was read: its due date
 * (or, when it prints none, its statement date plus
 * `CARD_DUE_FALLBACK_DAYS`) is more than one day before today. Its alerts
 * are in-app only.
 * @param dueDate - The due date, or null when the statement prints none.
 * @param statementDate - The last day of its period.
 * @param today - Today.
 * @returns True for a backfilled statement.
 */
function isHistorical(dueDate: string | null, statementDate: string, today: string): boolean {
  const reference = dueDate ?? addDays(statementDate, CARD_DUE_FALLBACK_DAYS)
  return reference < addDays(today, -1)
}

/**
 * An alert about to be recorded.
 */
interface Candidate {
  kind: FinanceCardAlertKind
  statement: CardStatementRow
  facts: CardAlertFacts
  isEmailed: boolean
}

/**
 * The card a statement belongs to, as an alert names it.
 * @param statement - The statement.
 * @returns The name and last four digits.
 */
function cardOf(statement: CardStatementRow): { name: string; mask: string } {
  return { name: statement.cardName, mask: statement.cardMask }
}

/**
 * The household's alerts that hold now and are not recorded yet.
 * @param tenantId - The household.
 * @param today - Today, in the household's time zone.
 * @param scope - Only this statement's alerts of these kinds, or every alert.
 * @returns The alerts to record.
 */
async function decide(
  tenantId: string,
  today: string,
  scope: EvaluationScope | undefined
): Promise<Candidate[]> {
  const [statements, keys] = await Promise.all([
    alertRepository.listCardStatements(tenantId),
    alertRepository.listKeys(tenantId),
  ])
  const candidates: Candidate[] = []
  /**
   * Whether an alert of this kind for this statement is still to decide.
   */
  const isOpen = (kind: FinanceCardAlertKind, statement: CardStatementRow): boolean =>
    (scope === undefined || scope.kinds.includes(kind)) &&
    !keys.has(`${KEY_PREFIXES[kind]}:${statement.id}`)

  for (const statement of statements) {
    if (scope !== undefined && statement.id !== scope.statementId) continue
    const totalDueMinor = amountIn(statement.summary, 'total_due_minor')
    const dueDate = dueDateIn(statement.summary)
    const card = cardOf(statement)

    const chargesMinor = amountIn(statement.summary, 'finance_charges_minor') ?? 0
    if (chargesMinor > 0 && isOpen('card_interest_charged', statement)) {
      candidates.push({
        kind: 'card_interest_charged',
        statement,
        facts: {
          kind: 'card_interest_charged',
          card,
          statementDate: statement.periodEnd,
          chargesMinor,
          totalDueMinor: totalDueMinor ?? null,
          dueDate,
        },
        isEmailed: !isHistorical(dueDate, statement.periodEnd, today),
      })
    }
    // The other alerts compare payments with the total due, so they need both it and the due date.
    if (dueDate === null || totalDueMinor === undefined || totalDueMinor <= 0) continue

    if (dueDate < today && isOpen('card_partial_payment', statement)) {
      // Payments are known once a later card statement, or the paying account's lines, reach the due date.
      const isCovered =
        statements.some(
          (other) =>
            other.accountId === statement.accountId &&
            other.id !== statement.id &&
            other.periodEnd >= dueDate
        ) ||
        (statement.paysFromAccountId !== null &&
          (await alertRepository.isKnownThrough(tenantId, statement.paysFromAccountId, dueDate)))
      if (isCovered) {
        const paidMinor = await paidTowards(tenantId, statement, dueDate)
        if (paidMinor < totalDueMinor) {
          candidates.push({
            kind: 'card_partial_payment',
            statement,
            facts: { kind: 'card_partial_payment', card, dueDate, totalDueMinor, paidMinor },
            isEmailed: daysFrom(dueDate, today) <= PARTIAL_PAYMENT_EMAIL_DAYS,
          })
        }
      }
    }

    const daysLeft = daysFrom(today, dueDate)
    if (daysLeft < 0 || daysLeft > CARD_ALERT_DAYS_AHEAD) continue
    const isDueOpen = isOpen('card_bill_due', statement)
    const isShortfallOpen =
      statement.paysFromAccountId !== null && isOpen('card_bill_exceeds_balance', statement)
    if (!isDueOpen && !isShortfallOpen) continue
    const remainderMinor = totalDueMinor - (await paidTowards(tenantId, statement, dueDate))
    if (remainderMinor <= 0) continue
    if (isDueOpen) {
      candidates.push({
        kind: 'card_bill_due',
        statement,
        facts: { kind: 'card_bill_due', card, dueDate, remainderMinor },
        isEmailed: true,
      })
    }
    if (
      isShortfallOpen &&
      statement.paysFromAccountId !== null &&
      statement.paysFromName !== null &&
      statement.paysFromMask !== null
    ) {
      const balance = await alertRepository.latestBalance(tenantId, statement.paysFromAccountId)
      if (balance !== undefined && remainderMinor > balance.balanceMinor) {
        candidates.push({
          kind: 'card_bill_exceeds_balance',
          statement,
          facts: {
            kind: 'card_bill_exceeds_balance',
            card,
            dueDate,
            remainderMinor,
            payingAccount: { name: statement.paysFromName, mask: statement.paysFromMask },
            balanceMinor: balance.balanceMinor,
            balanceAsOf: balance.asOf,
          },
          isEmailed: true,
        })
      }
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
  const rows: NewFinanceAlert[] = candidates.map((candidate) => ({
    tenantId,
    kind: candidate.kind,
    dedupeKey: `${KEY_PREFIXES[candidate.kind]}:${candidate.statement.id}`,
    statementId: candidate.statement.id,
    accountId: candidate.statement.accountId,
    details: { ...candidate.facts },
    isEmailed: candidate.isEmailed,
  }))
  const inserted = await withTransaction((tx) => alertRepository.insertNew(rows, tx))
  return inserted.length
}

/**
 * Whether an alert kind is a budget or spend-target alert.
 * @param kind - The kind.
 * @returns True for a budget or spend-target kind.
 */
function isBudgetKind(kind: FinanceAlertKind): boolean {
  return (FINANCE_BUDGET_ALERT_KINDS as readonly FinanceAlertKind[]).includes(kind)
}

/**
 * Whether an alert kind is the forecast shortfall.
 * @param kind - The kind.
 * @returns True for a forecast kind.
 */
function isForecastKind(kind: FinanceAlertKind): boolean {
  return (FINANCE_FORECAST_ALERT_KINDS as readonly FinanceAlertKind[]).includes(kind)
}

/**
 * Whether an alert kind is the statement-overdue alert.
 * @param kind - The kind.
 * @returns True for a statement kind.
 */
function isStatementKind(kind: FinanceAlertKind): boolean {
  return (FINANCE_STATEMENT_ALERT_KINDS as readonly FinanceAlertKind[]).includes(kind)
}

/**
 * Whether an alert kind is the unusual-transaction alert.
 * @param kind - The kind.
 * @returns True for an unusual-transaction kind.
 */
function isUnusualKind(kind: FinanceAlertKind): boolean {
  return (FINANCE_UNUSUAL_ALERT_KINDS as readonly FinanceAlertKind[]).includes(kind)
}

/**
 * The words of an alert row, from the figures it holds: a card alert's or a
 * budget alert's.
 * @param row - The alert.
 * @returns Its title, lead and next step.
 */
function copyOf(row: FinanceAlert): CardAlertCopy {
  // The row's details are the facts the evaluation wrote for this kind.
  const facts = { ...row.details, kind: row.kind }
  if (isForecastKind(row.kind)) return forecastAlertCopy(facts as ForecastAlertFacts)
  if (isUnusualKind(row.kind)) {
    return unusualTransactionAlertCopy(facts as UnusualTransactionAlertFacts)
  }
  if (isStatementKind(row.kind)) {
    return statementOverdueAlertCopy(facts as StatementOverdueAlertFacts)
  }
  return isBudgetKind(row.kind)
    ? budgetAlertCopy(facts as BudgetAlertFacts)
    : cardAlertCopy(facts as CardAlertFacts)
}

/**
 * The line a mail closes with: each family points to its own page.
 * @param kind - The alert's kind.
 * @param appName - The app's name.
 * @returns The closing line, or undefined for the default (a card alert's).
 */
function closingOf(kind: FinanceAlertKind, appName: string): string | undefined {
  if (isForecastKind(kind)) return `Open ${appName} to see the Planning page.`
  if (isStatementKind(kind)) return `Open ${appName} to upload statements.`
  if (isUnusualKind(kind)) return `Open ${appName} to see your transactions.`
  if (isBudgetKind(kind)) return `Open ${appName} to see your budgets.`
  return undefined
}

/**
 * Queue the notices of every alert of the household not yet sent: one per
 * active member, in-app and, unless the alert is in-app only, by email. An
 * alert is marked sent only once all its notices are queued; one whose
 * queueing fails is logged and left for the next evaluation.
 * @param tenantId - The household.
 * @param now - The evaluation's instant.
 * @returns How many alerts are still unsent.
 */
export async function sendPending(tenantId: string, now: Date): Promise<number> {
  const pending = await alertRepository.listPending(tenantId)
  if (pending.length === 0) return 0
  const members = await membershipRepository.listByTenant(tenantId)
  const recipients = members.map((member) => member.user).filter((user) => user.active)
  // The web turns a notice into a link to the household by its slug.
  const tenant = await tenantRepository.findById(tenantId)
  const slug = tenant?.slug
  const appName = appNameFor('web')
  let unsent = 0
  for (const row of pending) {
    try {
      const copy = copyOf(row)
      const closing = closingOf(row.kind, appName)
      for (const user of recipients) {
        const dedupeKey = `finance-alert-${row.id}-${user.id}`
        await addNotificationJob(
          {
            userId: user.id,
            type: NOTIFICATION_TYPE_OF[row.kind],
            title: copy.title,
            body: `${copy.lead} ${copy.nextStep}`,
            metadata: {
              alertId: row.id,
              kind: row.kind,
              statementId: row.statementId,
              accountId: row.accountId,
              templateKey: FINANCE_CARD_ALERT_TEMPLATE_KEY,
              ...(slug !== undefined && { slug }),
            },
            ...(row.isEmailed && {
              email: {
                to: user.email.toLowerCase(),
                templateKey: FINANCE_CARD_ALERT_TEMPLATE_KEY,
                variables: {
                  firstName: user.firstName ?? MISSING_FIRST_NAME_FALLBACK,
                  title: copy.title,
                  lead: copy.lead,
                  nextStep: copy.nextStep,
                  appName,
                  ...(closing !== undefined && { closing }),
                },
              },
            }),
            dedupeKey,
          },
          { jobId: dedupeKey }
        )
      }
      await alertRepository.markNotified(tenantId, row.id, now)
    } catch (error) {
      unsent += 1
      logger.error('An alert could not be queued', { error, tenantId, alertId: row.id })
    }
  }
  return unsent
}

/**
 * Decide and send one household's card-bill alerts as of an instant, after
 * first queueing any alert an earlier evaluation recorded but could not send.
 * @param tenantId - The household.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @param scope - Only this statement's alerts of these kinds; every alert when omitted.
 * @returns What it recorded and what is still unsent.
 * @throws {Error} When the household's statements or alerts cannot be read or written.
 */
export async function evaluateCardAlerts(
  tenantId: string,
  now: Date,
  scope?: EvaluationScope
): Promise<CardAlertEvaluation> {
  const candidates = await decide(tenantId, dayOf(now), scope)
  const recorded = await record(tenantId, candidates)
  const pending = await sendPending(tenantId, now)
  return { recorded, pending }
}

/**
 * The interest alert of a statement just imported, and any unsent alert of
 * its household. Never throws: the import is stored, and the daily run
 * decides and sends whatever this misses.
 * @param tenantId - The household.
 * @param statementId - The statement just imported.
 * @param now - The instant, for tests; the import's time by default.
 */
export async function alertCardInterestQuietly(
  tenantId: string,
  statementId: string,
  now: Date = new Date()
): Promise<void> {
  try {
    await evaluateCardAlerts(tenantId, now, { statementId, kinds: ['card_interest_charged'] })
  } catch (error) {
    logger.error('The card interest alert could not be decided', { error, tenantId, statementId })
  }
}

/**
 * The daily run: evaluate every household with a live card or an unsent
 * alert. A household that throws is logged and the others still run.
 * @param now - The instant; its Asia/Kolkata day is "today".
 * @returns How many households were evaluated.
 * @throws {CardAlertsIncompleteError} When a household threw or kept an unsent alert, so the job retries.
 */
export async function runCardAlerts(now: Date): Promise<{ households: number }> {
  const tenantIds = await alertRepository.listTenantIdsToEvaluate()
  let incomplete = 0
  for (const tenantId of tenantIds) {
    try {
      const evaluation = await evaluateCardAlerts(tenantId, now)
      if (evaluation.pending > 0) incomplete += 1
    } catch (error) {
      incomplete += 1
      logger.error('Card alerts for a household did not finish', { error, tenantId })
    }
  }
  if (incomplete > 0) throw new CardAlertsIncompleteError(incomplete)
  return { households: tenantIds.length }
}
