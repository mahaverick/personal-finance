import { queryOptions, useQuery } from '@tanstack/react-query'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import type { ApiSuccess } from '@/types/api.types'
import type { HoldingsView } from '@/types/finance.types'

/** Which snapshot and whose holdings: a day (the newest when absent) and a person (everyone when absent). */
export interface HoldingsRequest {
  asOf?: string
  memberId?: string
}

/**
 * The household's holdings as of a day, merged across its broker accounts.
 * @param slug - The household.
 * @param request - The snapshot day and person, each optional.
 */
export function holdingsQueryOptions(slug: string, { asOf, memberId }: HoldingsRequest = {}) {
  return queryOptions({
    queryKey: [...financeKeys.holdings(slug), asOf ?? null, memberId ?? null] as const,
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<HoldingsView>>(`/tenants/${slug}/finance/holdings`, {
          params: { asOf, memberId },
          signal,
        })
      ),
  })
}

/**
 * Reads the household's holdings.
 * @param slug - The household.
 * @param request - The snapshot day and person, each optional.
 */
export function useHoldings(slug: string, request: HoldingsRequest = {}) {
  return useQuery(holdingsQueryOptions(slug, request))
}
