/**
 * @file The words of the unusual-transaction alert: which account, the
 * amount and the day, and whether it is larger than usual or to a new
 * merchant. The in-app notice and the mail (rendered by the card alert's
 * mail, which takes a title, lead and next step) read the same words. It
 * never names the merchant or the description.
 */
import type { FinanceUnusualAlertKind } from '@/constants/finance.constants'
import type { BudgetAlertCopy } from '@/templates/email/finance-budget-alert.template'
import { formatDateInZone } from '@/utilities/date-text.utilities'
import { formatRupees } from '@/utilities/money-text.utilities'

/**
 * Why the payment is unusual: it is large, or it went to a merchant the
 * household has not paid in a year.
 */
type UnusualReason = 'large' | 'new_merchant'

/**
 * What the alert states. The amount is paise; `postedOn` is `YYYY-MM-DD`.
 */
export interface UnusualTransactionAlertFacts {
  kind: FinanceUnusualAlertKind
  accountName: string
  postedOn: string
  amountMinor: number
  reason: UnusualReason
}

/**
 * Write the alert's title, lead and next step. The title names no amount,
 * since a mail preview stores it.
 * @param facts - What the alert states.
 * @returns The words.
 */
export function unusualTransactionAlertCopy(facts: UnusualTransactionAlertFacts): BudgetAlertCopy {
  const day = formatDateInZone(new Date(`${facts.postedOn}T00:00:00Z`), 'UTC')
  const payment = `${facts.accountName}: a ₹${formatRupees(facts.amountMinor)} payment on ${day}`
  return {
    title: 'Unusual payment',
    lead:
      facts.reason === 'large'
        ? `${payment} is larger than usual.`
        : `${payment} to a new merchant.`,
    nextStep: 'Check it on the Transactions page.',
  }
}
