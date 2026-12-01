/**
 * @file The words of the statement-overdue alert: which account and the day
 * its latest statement ends. The in-app notice and the mail (rendered by the
 * card alert's mail, which takes a title, lead and next step) read the same
 * words. It names the account and a day, never a merchant, a description or
 * an amount.
 */
import type { FinanceStatementAlertKind } from '@/constants/finance.constants'
import type { BudgetAlertCopy } from '@/templates/email/finance-budget-alert.template'
import { formatDateInZone } from '@/utilities/date-text.utilities'

/**
 * What the alert states. `latestPeriodEnd` is `YYYY-MM-DD`.
 */
export interface StatementOverdueAlertFacts {
  kind: FinanceStatementAlertKind
  accountName: string
  latestPeriodEnd: string
}

/**
 * Write the alert's title, lead and next step.
 * @param facts - What the alert states.
 * @returns The words.
 */
export function statementOverdueAlertCopy(facts: StatementOverdueAlertFacts): BudgetAlertCopy {
  const day = formatDateInZone(new Date(`${facts.latestPeriodEnd}T00:00:00Z`), 'UTC')
  return {
    title: 'Statement overdue',
    lead: `${facts.accountName}: the latest statement ends ${day}.`,
    nextStep: 'Upload a newer one to keep budgets and the forecast up to date.',
  }
}
