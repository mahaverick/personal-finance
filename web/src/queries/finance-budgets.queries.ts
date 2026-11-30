import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import type { ApiSuccess } from '@/types/api.types'
import type {
  BudgetRecord,
  BudgetsOverview,
  SpendTargetRecord,
  SpendTargetsView,
} from '@/types/finance.types'

/** What `POST /finance/budgets` takes. */
export interface CreateBudgetBody {
  categoryId: string
  memberId: string | null
  amountMinor: number
  warnPct: number
}

/** What `PATCH /finance/budgets/:id` takes: the amount, the warning, or both. */
export interface UpdateBudgetBody {
  amountMinor?: number
  warnPct?: number
}

/** What `POST /finance/spend-targets` takes. */
export interface CreateSpendTargetBody {
  accountId: string
  name: string
  amountMinor: number
  startsOn: string
  endsOn: string
  excludedCategoryIds: string[]
}

/** What `PATCH /finance/spend-targets/:id` takes: any of the fields. */
export type UpdateSpendTargetBody = Partial<CreateSpendTargetBody>

/**
 * The household's budgets and their progress in a month.
 * @param slug - The household.
 * @param month - `YYYY-MM`; the current month when absent.
 */
export function budgetsQueryOptions(slug: string, month?: string) {
  return queryOptions({
    queryKey: [...financeKeys.budgets(slug), month ?? null] as const,
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<BudgetsOverview>>(`/tenants/${slug}/finance/budgets`, {
          params: { month },
          signal,
        })
      ),
  })
}

/**
 * Reads the household's budgets for a month.
 * @param slug - The household.
 * @param month - `YYYY-MM`; the current month when absent.
 */
export function useBudgets(slug: string, month?: string) {
  return useQuery(budgetsQueryOptions(slug, month))
}

/**
 * The three-month average a new budget would start from.
 * @param slug - The household.
 * @param categoryId - The category.
 * @param memberId - The person; null for everyone.
 * @param month - `YYYY-MM`, the month the budget is added in.
 */
export function budgetAverageQueryOptions(
  slug: string,
  categoryId: string,
  memberId: string | null,
  month: string
) {
  return queryOptions({
    queryKey: [...financeKeys.budgets(slug), 'average', categoryId, memberId, month] as const,
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<{ threeMonthAverageMinor: number }>>(
          `/tenants/${slug}/finance/budgets/average`,
          { params: { categoryId, memberId: memberId ?? undefined, month }, signal }
        )
      ),
  })
}

/**
 * The household's spend targets and their progress.
 * @param slug - The household.
 */
export function spendTargetsQueryOptions(slug: string) {
  return queryOptions({
    queryKey: financeKeys.spendTargets(slug),
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<SpendTargetsView>>(
          `/tenants/${slug}/finance/spend-targets`,
          { signal }
        )
      ),
  })
}

/**
 * Reads the household's spend targets.
 * @param slug - The household.
 */
export function useSpendTargets(slug: string) {
  return useQuery(spendTargetsQueryOptions(slug))
}

/** The budgets every month shows, stale after any budget write. */
function useRefreshBudgets(slug: string) {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: financeKeys.budgets(slug) })
}

/**
 * Adds a budget.
 * @param slug - The household.
 */
export function useCreateBudget(slug: string) {
  const refresh = useRefreshBudgets(slug)
  return useMutation({
    mutationFn: async (body: CreateBudgetBody) =>
      unwrap(
        await apiClient.post<ApiSuccess<BudgetRecord>>(`/tenants/${slug}/finance/budgets`, body)
      ),
    onSettled: refresh,
  })
}

/**
 * Changes a budget's amount or warning.
 * @param slug - The household.
 */
export function useUpdateBudget(slug: string) {
  const refresh = useRefreshBudgets(slug)
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateBudgetBody }) =>
      unwrap(
        await apiClient.patch<ApiSuccess<BudgetRecord>>(
          `/tenants/${slug}/finance/budgets/${id}`,
          body
        )
      ),
    onSettled: refresh,
  })
}

/**
 * Removes a budget (the API answers 204).
 * @param slug - The household.
 */
export function useDeleteBudget(slug: string) {
  const refresh = useRefreshBudgets(slug)
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/tenants/${slug}/finance/budgets/${id}`)
    },
    onSettled: refresh,
  })
}

/** The targets list, stale after any target write. */
function useRefreshTargets(slug: string) {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: financeKeys.spendTargets(slug) })
}

/**
 * Adds a spend target.
 * @param slug - The household.
 */
export function useCreateSpendTarget(slug: string) {
  const refresh = useRefreshTargets(slug)
  return useMutation({
    mutationFn: async (body: CreateSpendTargetBody) =>
      unwrap(
        await apiClient.post<ApiSuccess<SpendTargetRecord>>(
          `/tenants/${slug}/finance/spend-targets`,
          body
        )
      ),
    onSettled: refresh,
  })
}

/**
 * Changes a spend target.
 * @param slug - The household.
 */
export function useUpdateSpendTarget(slug: string) {
  const refresh = useRefreshTargets(slug)
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateSpendTargetBody }) =>
      unwrap(
        await apiClient.patch<ApiSuccess<SpendTargetRecord>>(
          `/tenants/${slug}/finance/spend-targets/${id}`,
          body
        )
      ),
    onSettled: refresh,
  })
}

/**
 * Removes a spend target (the API answers 204).
 * @param slug - The household.
 */
export function useDeleteSpendTarget(slug: string) {
  const refresh = useRefreshTargets(slug)
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/tenants/${slug}/finance/spend-targets/${id}`)
    },
    onSettled: refresh,
  })
}
