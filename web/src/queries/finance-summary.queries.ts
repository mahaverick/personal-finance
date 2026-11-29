import { queryOptions, useQuery } from '@tanstack/react-query'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import type { ApiSuccess } from '@/types/api.types'
import type { FinanceSummary } from '@/types/finance.types'

/**
 * The household's totals and breakdowns for a range of days.
 * @param slug - The household.
 * @param from - The first day, `YYYY-MM-DD`.
 * @param to - The last day, `YYYY-MM-DD`.
 */
export function financeSummaryQueryOptions(slug: string, from: string, to: string) {
  return queryOptions({
    queryKey: [...financeKeys.summary(slug), from, to] as const,
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<FinanceSummary>>(`/tenants/${slug}/finance/summary`, {
          params: { from, to },
          signal,
        })
      ),
  })
}

/**
 * Reads the household's summary for a range.
 * @param slug - The household.
 * @param from - The first day.
 * @param to - The last day.
 */
export function useFinanceSummary(slug: string, from: string, to: string) {
  return useQuery(financeSummaryQueryOptions(slug, from, to))
}
