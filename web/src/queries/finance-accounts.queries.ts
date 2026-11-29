import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { z } from 'zod'
import type { FinanceStatementFormat } from '@/constants/finance'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import type {
  createFinanceAccountSchema,
  updateFinanceAccountSchema,
  updateFinanceMemberSchema,
} from '@/schemas/finance.schemas'
import type { ApiSuccess } from '@/types/api.types'
import type { FinanceAccount, FinanceMember } from '@/types/finance.types'

/** What `POST /finance/accounts` takes: the form's parsed values and the format they imply. */
export type CreateFinanceAccountBody = z.output<typeof createFinanceAccountSchema> & {
  statementFormat: FinanceStatementFormat | null
}

/** What `PATCH /finance/accounts/:id` takes: only the fields that changed. */
export type UpdateFinanceAccountBody = Partial<z.output<typeof updateFinanceAccountSchema>>

/** What `PATCH /finance/members/:id` takes: only the fields that changed. */
export type UpdateFinanceMemberBody = Partial<z.output<typeof updateFinanceMemberSchema>>

/**
 * The household's people.
 * @param slug - The household.
 */
export function financeMembersQueryOptions(slug: string) {
  return queryOptions({
    queryKey: financeKeys.members(slug),
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<FinanceMember[]>>(`/tenants/${slug}/finance/members`, {
          signal,
        })
      ),
  })
}

/**
 * Reads the household's people.
 * @param slug - The household.
 */
export function useFinanceMembers(slug: string) {
  return useQuery(financeMembersQueryOptions(slug))
}

/**
 * The household's accounts.
 * @param slug - The household.
 */
export function financeAccountsQueryOptions(slug: string) {
  return queryOptions({
    queryKey: financeKeys.accounts(slug),
    queryFn: async ({ signal }) =>
      unwrap(
        await apiClient.get<ApiSuccess<FinanceAccount[]>>(`/tenants/${slug}/finance/accounts`, {
          signal,
        })
      ),
  })
}

/**
 * Reads the household's accounts.
 * @param slug - The household.
 */
export function useFinanceAccounts(slug: string) {
  return useQuery(financeAccountsQueryOptions(slug))
}

/**
 * Saves a person's name and the names their statements print.
 * @param slug - The household.
 */
export function useUpdateFinanceMember(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateFinanceMemberBody }) =>
      unwrap(
        await apiClient.patch<ApiSuccess<FinanceMember>>(
          `/tenants/${slug}/finance/members/${id}`,
          body
        )
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: financeKeys.members(slug) }),
  })
}

/**
 * Creates an account. A 409 `ACCOUNT_EXISTS` means one with this number is already there.
 * @param slug - The household.
 */
export function useCreateFinanceAccount(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: CreateFinanceAccountBody) =>
      unwrap(
        await apiClient.post<ApiSuccess<FinanceAccount>>(`/tenants/${slug}/finance/accounts`, body)
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: financeKeys.accounts(slug) }),
  })
}

/**
 * Saves the changed fields of an account.
 * @param slug - The household.
 */
export function useUpdateFinanceAccount(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateFinanceAccountBody }) =>
      unwrap(
        await apiClient.patch<ApiSuccess<FinanceAccount>>(
          `/tenants/${slug}/finance/accounts/${id}`,
          body
        )
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: financeKeys.accounts(slug) }),
  })
}

/**
 * Saves an account's statement password, or removes it with `null`. The
 * answer carries `hasPassword`, never the password.
 * @param slug - The household.
 */
export function useSetAccountPassword(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, password }: { id: string; password: string | null }) =>
      unwrap(
        await apiClient.put<ApiSuccess<FinanceAccount>>(
          `/tenants/${slug}/finance/accounts/${id}/password`,
          { password }
        )
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: financeKeys.accounts(slug) }),
  })
}
