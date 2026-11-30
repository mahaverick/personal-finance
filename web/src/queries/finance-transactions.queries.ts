import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import { listQueryOptions } from '@/queries/list.queries'
import type { ApiSuccess } from '@/types/api.types'
import type { FinanceCategory, FinanceTransaction } from '@/types/finance.types'
import type { ListRequest } from '@/types/list.types'

/**
 * What `PATCH /finance/transactions/:id` takes: only what changed. A rule needs
 * a category; `notTransfer` unlinks a transfer and its pair for good.
 */
export interface UpdateTransactionBody {
  categoryId?: string
  memberId?: string | null
  note?: string | null
  createRule?: { pattern: string }
  notTransfer?: true
}

/**
 * One page of the household's transactions, newest first.
 * @param slug - The household.
 * @param request - From `listRequest(transactionsList, …)`.
 */
export function transactionsListOptions(slug: string, request: ListRequest) {
  return listQueryOptions<FinanceTransaction>({
    key: financeKeys.transactions(slug),
    path: `/tenants/${slug}/finance/transactions`,
    request,
  })
}

/**
 * The household's categories.
 * @param slug - The household.
 */
export function financeCategoriesQueryOptions(slug: string) {
  return queryOptions({
    queryKey: financeKeys.categories(slug),
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<FinanceCategory[]>>(`/tenants/${slug}/finance/categories`, {
          signal,
        })
      ),
  })
}

/**
 * Reads the household's categories.
 * @param slug - The household.
 */
export function useFinanceCategories(slug: string) {
  return useQuery(financeCategoriesQueryOptions(slug))
}

/**
 * Edits one transaction. A new rule also recategorises other lines, so the
 * transactions, the summary, the budgets, the spend targets and the forecast are stale
 * afterwards, settled or not.
 * @param slug - The household.
 */
export function useUpdateTransaction(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateTransactionBody }) =>
      unwrap(
        await apiClient.patch<ApiSuccess<FinanceTransaction>>(
          `/tenants/${slug}/finance/transactions/${id}`,
          body
        )
      ),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: financeKeys.transactions(slug) }),
        queryClient.invalidateQueries({ queryKey: financeKeys.summary(slug) }),
        // A re-categorised or re-assigned line moves budget and target spend.
        queryClient.invalidateQueries({ queryKey: financeKeys.budgets(slug) }),
        queryClient.invalidateQueries({ queryKey: financeKeys.spendTargets(slug) }),
        // A re-categorised line moves what the forecast counts as everyday spending.
        queryClient.invalidateQueries({ queryKey: financeKeys.forecast(slug) }),
        queryClient.invalidateQueries({ queryKey: financeKeys.expectedItems(slug) }),
      ]),
  })
}
