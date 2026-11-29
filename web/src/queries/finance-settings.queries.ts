import { useQuery } from '@tanstack/react-query'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import type { ApiSuccess } from '@/types/api.types'
import type { FinanceSettings } from '@/types/finance.types'

/**
 * Reads the household's finance settings: whether AI categorisation is on.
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
