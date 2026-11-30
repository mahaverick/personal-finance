/**
 * @file The words of the forecast shortfall alert: which account, the day it
 * is forecast to go below zero and the balance then. The in-app notice and
 * the mail (rendered by the card alert's mail, which takes a title, lead and
 * next step) read the same words. It names the account and an amount, never
 * a merchant, an item or a description.
 */
import type { FinanceForecastAlertKind } from '@/constants/finance.constants'
import type { BudgetAlertCopy } from '@/templates/email/finance-budget-alert.template'
import { formatDateInZone } from '@/utilities/date-text.utilities'
import { formatRupees } from '@/utilities/money-text.utilities'

/**
 * What the alert states. The amount is paise and negative; `on` is `YYYY-MM-DD`.
 */
export interface ForecastAlertFacts {
  kind: FinanceForecastAlertKind
  accountName: string
  on: string
  amountMinor: number
}

/**
 * Write the alert's title, lead and next step. The title names no amount,
 * since a mail preview stores it.
 * @param facts - What the alert states.
 * @returns The words.
 */
export function forecastAlertCopy(facts: ForecastAlertFacts): BudgetAlertCopy {
  const day = formatDateInZone(new Date(`${facts.on}T00:00:00Z`), 'UTC')
  const sign = facts.amountMinor < 0 ? '-' : ''
  return {
    title: 'Balance forecast below zero',
    lead: `${facts.accountName} may go below zero around ${day} (forecast ₹${sign}${formatRupees(Math.abs(facts.amountMinor))}).`,
    nextStep: 'Check upcoming bills on the Planning page.',
  }
}
