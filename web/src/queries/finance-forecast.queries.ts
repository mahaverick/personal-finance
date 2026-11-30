import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient, unwrap } from '@/http/client'
import type { ExpectedItemBody } from '@/lib/finance-forecast'
import { financeKeys } from '@/queries/finance-keys.queries'
import type { ApiSuccess } from '@/types/api.types'
import type {
  ExpectedItemRecord,
  ExpectedItemStatus,
  ExpectedItemsView,
  Forecast,
} from '@/types/finance.types'

/** How far ahead the Planning page looks. */
export const FORECAST_DAYS = 90

/** What `PATCH /finance/expected-items/:id` takes: any of the fields, or the status. */
export type UpdateExpectedItemBody = Partial<ExpectedItemBody> & { status?: ExpectedItemStatus }

/**
 * The forecast of every savings account.
 * @param slug - The household.
 */
export function forecastQueryOptions(slug: string) {
  return queryOptions({
    queryKey: [...financeKeys.forecast(slug), FORECAST_DAYS] as const,
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<Forecast>>(`/tenants/${slug}/finance/forecast`, {
          params: { days: FORECAST_DAYS },
          signal,
        })
      ),
  })
}

/**
 * Reads the household's forecast.
 * @param slug - The household.
 */
export function useForecast(slug: string) {
  return useQuery(forecastQueryOptions(slug))
}

/**
 * The household's suggested and confirmed expected items.
 * @param slug - The household.
 */
export function expectedItemsQueryOptions(slug: string) {
  return queryOptions({
    queryKey: financeKeys.expectedItems(slug),
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<ExpectedItemsView>>(
          `/tenants/${slug}/finance/expected-items`,
          { signal }
        )
      ),
  })
}

/**
 * Reads the household's expected items.
 * @param slug - The household.
 */
export function useExpectedItems(slug: string) {
  return useQuery(expectedItemsQueryOptions(slug))
}

/** The items and the forecast built from them, stale after any item write. */
function useRefreshPlanning(slug: string) {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: financeKeys.expectedItems(slug) }),
      queryClient.invalidateQueries({ queryKey: financeKeys.forecast(slug) }),
    ])
}

/**
 * Adds an expected item.
 * @param slug - The household.
 */
export function useCreateExpectedItem(slug: string) {
  const refresh = useRefreshPlanning(slug)
  return useMutation({
    mutationFn: async (body: ExpectedItemBody) =>
      unwrap(
        await apiClient.post<ApiSuccess<ExpectedItemRecord>>(
          `/tenants/${slug}/finance/expected-items`,
          body
        )
      ),
    onSettled: refresh,
  })
}

/**
 * Changes an expected item, or confirms or dismisses it.
 * @param slug - The household.
 */
export function useUpdateExpectedItem(slug: string) {
  const refresh = useRefreshPlanning(slug)
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateExpectedItemBody }) =>
      unwrap(
        await apiClient.patch<ApiSuccess<ExpectedItemRecord>>(
          `/tenants/${slug}/finance/expected-items/${id}`,
          body
        )
      ),
    onSettled: refresh,
  })
}

/**
 * Removes an expected item (the API answers 204).
 * @param slug - The household.
 */
export function useDeleteExpectedItem(slug: string) {
  const refresh = useRefreshPlanning(slug)
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/tenants/${slug}/finance/expected-items/${id}`)
    },
    onSettled: refresh,
  })
}

/**
 * Looks for recurring payments in the statements and suggests them.
 * @param slug - The household.
 * @returns The mutation; its result is how many new suggestions were added.
 */
export function useDetectExpectedItems(slug: string) {
  const refresh = useRefreshPlanning(slug)
  return useMutation({
    mutationFn: async () =>
      unwrap(
        await apiClient.post<ApiSuccess<{ suggested: number }>>(
          `/tenants/${slug}/finance/expected-items/detect`
        )
      ),
    onSettled: refresh,
  })
}
