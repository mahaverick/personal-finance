/**
 * @file The pass that follows a change to a household's transactions: match
 * transfers first, so their flags are set, then categorise, so a transfer
 * reads as one, and then suggest recurring items, then evaluate the budget and spend-target alerts, the unusual-transaction alert and the forecast shortfall alert. Each step logs its own failure and never throws.
 */
import { evaluateBudgetAlertsQuietly } from '@/services/finance/budget-alert.service'
import { categoriseTransactionsQuietly } from '@/services/finance/categorisation.service'
import { evaluateForecastAlertsQuietly } from '@/services/finance/forecast-alert.service'
import { detectRecurringQuietly } from '@/services/finance/recurring-detection.service'
import { matchTransfersQuietly } from '@/services/finance/transfer-matching.service'
import { evaluateUnusualTransactionsQuietly } from '@/services/finance/unusual-transaction-alert.service'

/**
 * Match transfers, categorise and detect recurring items, after a change that already committed.
 * @param tenantId - The household.
 * @param transactionIds - The rows just stored, or undefined for every row that needs a decision.
 * @param options - What the pass may do.
 * @param options.useAi - Whether merchants may be sent to the AI: true after an import, false after a delete.
 */
export async function reconcileQuietly(
  tenantId: string,
  transactionIds: string[] | undefined,
  options: { useAi: boolean }
): Promise<void> {
  await matchTransfersQuietly(tenantId, transactionIds)
  await categoriseTransactionsQuietly(tenantId, transactionIds, options)
  await detectRecurringQuietly(tenantId)
  await evaluateBudgetAlertsQuietly(tenantId)
  await evaluateUnusualTransactionsQuietly(tenantId, transactionIds)
  await evaluateForecastAlertsQuietly(tenantId)
}
