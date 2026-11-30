/**
 * @file The words of the budget and spend-target alerts: a warning at a
 * budget's percentage, an exceeded budget, a spend target behind pace and a
 * target reached. `budgetAlertCopy` writes each one's title, lead and next
 * step from its figures; the in-app notice and the mail (rendered by the
 * card alert's mail, which takes a title, lead and next step) read the same
 * words. An alert names a category, a person or a target, rupee amounts,
 * percentages and a month, never a merchant or a description.
 */
import type { FinanceBudgetAlertKind } from '@/constants/finance.constants'
import { formatDateInZone } from '@/utilities/date-text.utilities'
import { formatRupees } from '@/utilities/money-text.utilities'

/**
 * What each alert states. Amounts are paise; `month` is `YYYY-MM`; `endsOn` is `YYYY-MM-DD`.
 */
export type BudgetAlertFacts =
  | {
      kind: Extract<FinanceBudgetAlertKind, 'budget_warning' | 'budget_exceeded'>
      categoryName: string
      /**
       * The person a personal budget limits; null for the household's.
       */
      memberName: string | null
      amountMinor: number
      spentMinor: number
      month: string
    }
  | {
      kind: Extract<FinanceBudgetAlertKind, 'spend_target_behind'>
      name: string
      amountMinor: number
      spentMinor: number
      requiredMonthlyMinor: number
      recentMonthlyMinor: number
      endsOn: string
    }
  | {
      kind: Extract<FinanceBudgetAlertKind, 'spend_target_reached'>
      name: string
      amountMinor: number
    }

/**
 * An alert's words.
 */
export interface BudgetAlertCopy {
  title: string
  lead: string
  nextStep: string
}

/**
 * An amount in paise as copy reads it.
 * @param amountMinor - The amount.
 * @returns For example "₹1,23,456".
 */
function rupees(amountMinor: number): string {
  return `₹${formatRupees(amountMinor)}`
}

/**
 * A month as copy reads it.
 * @param month - `YYYY-MM`.
 * @returns For example "November 2026".
 */
function monthText(month: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`))
}

/**
 * The share of a budget spent, for display only, to one decimal and never below 0.
 * @param spentMinor - What was spent.
 * @param amountMinor - The budget.
 * @returns For example "80" or "123.3".
 */
function percentText(spentMinor: number, amountMinor: number): string {
  return String(Math.round((Math.max(spentMinor, 0) * 1000) / amountMinor) / 10)
}

/**
 * Write an alert's title, lead and next step from its figures. The title
 * names no amount, since a mail preview stores it.
 * @param facts - What the alert states.
 * @returns The words.
 */
export function budgetAlertCopy(facts: BudgetAlertFacts): BudgetAlertCopy {
  switch (facts.kind) {
    case 'budget_warning':
    case 'budget_exceeded': {
      const who =
        facts.memberName === null
          ? facts.categoryName
          : `${facts.categoryName} · ${facts.memberName}`
      const spent = `${rupees(facts.spentMinor)} of ${rupees(facts.amountMinor)} spent in ${monthText(facts.month)} (${percentText(facts.spentMinor, facts.amountMinor)}%).`
      if (facts.kind === 'budget_warning') {
        return {
          title: 'Budget nearly used',
          lead: `${who}: ${spent}`,
          nextStep: 'Open the Budgets page to see where it went.',
        }
      }
      if (facts.spentMinor === facts.amountMinor) {
        return {
          title: 'Budget reached',
          lead: `${who}: has reached its budget. ${spent}`,
          nextStep: 'Open the Budgets page to see where it went.',
        }
      }
      return {
        title: 'Over budget',
        lead: `${who}: over budget by ${rupees(facts.spentMinor - facts.amountMinor)}. ${spent}`,
        nextStep: 'Open the Budgets page to see where it went.',
      }
    }
    case 'spend_target_behind': {
      return {
        title: 'Spend target behind',
        lead: `${facts.name}: ${rupees(facts.spentMinor)} of ${rupees(facts.amountMinor)}. Needs ${rupees(facts.requiredMonthlyMinor)}/month to ${formatDateInZone(new Date(`${facts.endsOn}T00:00:00Z`), 'UTC')}; recent pace ${rupees(facts.recentMonthlyMinor)}/month.`,
        nextStep: 'Open the Budgets page to see the pace.',
      }
    }
    case 'spend_target_reached': {
      return {
        title: 'Spend target reached',
        lead: `${facts.name}: ${rupees(facts.amountMinor)} reached.`,
        nextStep: 'Open the Budgets page to see the target.',
      }
    }
  }
}
