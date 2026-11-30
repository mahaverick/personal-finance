/**
 * @file What a card statement says about its bill, shared by the card-bill
 * alerts and the forecast: the figures its summary prints, its due date, and
 * what was paid towards it after the statement date and up to the due date,
 * from the card's side and the paying account's side, each payment once, in
 * total or by day.
 */
import {
  FinanceAlertRepository,
  type CardStatementRow,
} from '@/repositories/finance-alert.repository'

const alertRepository = new FinanceAlertRepository()

/**
 * A whole number of paise from a statement summary.
 * @param summary - The summary.
 * @param key - The figure.
 * @returns The amount, or undefined when absent or not a whole number.
 */
export function amountIn(summary: Record<string, unknown>, key: string): number | undefined {
  const value = summary[key]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

/**
 * The due date a card summary prints.
 * @param summary - The summary.
 * @returns `YYYY-MM-DD`, or null when it prints none.
 */
export function dueDateIn(summary: Record<string, unknown>): string | null {
  const value = summary.due_date
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
}

/**
 * What was paid towards a statement's bill after a day (its statement date
 * by default) and up to another (its due date, for the alerts), from the
 * card's side and the paying account's side, each payment once.
 * @param tenantId - The household.
 * @param statement - The statement.
 * @param through - The last day counted, `YYYY-MM-DD`.
 * @param after - The day after which payments count; the statement date by default.
 * @returns The paise paid; 0 when `through` is not after `after`.
 */
export async function paidTowards(
  tenantId: string,
  statement: CardStatementRow,
  through: string,
  after: string = statement.periodEnd
): Promise<number> {
  if (through <= after) return 0
  return alertRepository.sumBillPayments(
    tenantId,
    { id: statement.accountId, mask: statement.cardMask, institution: statement.cardInstitution },
    statement.paysFromAccountId,
    after,
    through
  )
}

/**
 * `paidTowards` by the day each payment was posted on, for a forecast that
 * dates a late payment on its own day.
 * @param tenantId - The household.
 * @param statement - The statement.
 * @param through - The last day counted, `YYYY-MM-DD`.
 * @param after - The day after which payments count.
 * @returns Each day with a payment and its paise, oldest first; none when `through` is not after `after`.
 */
export async function paymentsTowards(
  tenantId: string,
  statement: CardStatementRow,
  through: string,
  after: string
): Promise<{ on: string; amountMinor: number }[]> {
  if (through <= after) return []
  return alertRepository.listBillPayments(
    tenantId,
    { id: statement.accountId, mask: statement.cardMask, institution: statement.cardInstitution },
    statement.paysFromAccountId,
    after,
    through
  )
}
