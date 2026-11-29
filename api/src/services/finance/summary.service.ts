/**
 * @file The household summary for the dashboard: income, spending, what is
 * left of the income, and interest and fees, with spending by category,
 * person, account, month and merchant, over a range of posting days. Lines
 * on a soft-deleted account count nowhere, as in the transaction list.
 */
import {
  FinanceSummaryRepository,
  type SummaryFigures,
} from '@/repositories/finance-summary.repository'
import type { FinanceSummaryQuery } from '@/validators/finance.validators'

const summaryRepository = new FinanceSummaryRepository()

/**
 * The household summary: `savingsMinor` is income less spending, negative
 * when more went out than came in.
 */
export type FinanceSummary = SummaryFigures & { savingsMinor: number }

/**
 * The household's summary for a range.
 * @param tenantId - The household.
 * @param query - The parsed range.
 * @returns The summary, every amount in paise.
 */
export async function getFinanceSummary(
  tenantId: string,
  query: FinanceSummaryQuery
): Promise<FinanceSummary> {
  const figures = await summaryRepository.summarise(tenantId, query.from, query.to)
  return {
    incomeMinor: figures.incomeMinor,
    spendMinor: figures.spendMinor,
    savingsMinor: figures.incomeMinor - figures.spendMinor,
    interestAndFeesMinor: figures.interestAndFeesMinor,
    byCategory: figures.byCategory,
    byMember: figures.byMember,
    byAccount: figures.byAccount,
    byMonth: figures.byMonth,
    topMerchants: figures.topMerchants,
  }
}
