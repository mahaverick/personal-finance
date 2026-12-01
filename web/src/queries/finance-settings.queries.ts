import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import type { ApiSuccess } from '@/types/api.types'
import type { FinanceSettings, FinanceSettingsChanges, OverdueAccount } from '@/types/finance.types'

/**
 * Reads the household's finance settings: whether AI categorisation is on and
 * the alert thresholds.
 * @param slug - The household.
 */
export function useFinanceSettings(slug: string) {
  return useQuery({
    queryKey: financeKeys.settings(slug),
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<FinanceSettings>>(`/tenants/${slug}/finance/settings`, {
          signal,
        })
      ),
  })
}

/**
 * Saves the changed alert thresholds. Overdue accounts depend on the days, so
 * they are read again.
 * @param slug - The household.
 */
export function useUpdateFinanceSettings(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: FinanceSettingsChanges) =>
      unwrap(
        await apiClient.patch<ApiSuccess<FinanceSettings>>(
          `/tenants/${slug}/finance/settings`,
          body
        )
      ),
    onSuccess: (saved) => queryClient.setQueryData(financeKeys.settings(slug), saved),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: financeKeys.settings(slug) }),
        queryClient.invalidateQueries({ queryKey: financeKeys.overdue(slug) }),
      ]),
  })
}

/**
 * The accounts whose newest statement is overdue.
 * @param slug - The household.
 */
export function overdueStatementsOptions(slug: string) {
  return queryOptions({
    queryKey: financeKeys.overdue(slug),
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<{ accounts: OverdueAccount[] }>>(
          `/tenants/${slug}/finance/statements/overdue`,
          { signal }
        )
      ).accounts,
  })
}
