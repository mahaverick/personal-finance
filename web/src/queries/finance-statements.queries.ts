import { useMutation, useQueryClient } from '@tanstack/react-query'
import { STATEMENT_UPLOAD_TIMEOUT_MS, XLSX_CONTENT_TYPE } from '@/constants/finance'
import { apiClient, unwrap } from '@/http/client'
import { financeKeys } from '@/queries/finance-keys.queries'
import { listQueryOptions } from '@/queries/list.queries'
import type { ApiSuccess } from '@/types/api.types'
import type { FinanceStatement, UploadedStatement } from '@/types/finance.types'
import type { ListRequest } from '@/types/list.types'

/**
 * One page of the household's statements, newest upload first.
 * @param slug - The household.
 * @param request - From `listRequest(statementsList, …)`.
 */
export function statementsListOptions(slug: string, request: ListRequest) {
  return listQueryOptions<FinanceStatement>({
    key: financeKeys.statements(slug),
    path: `/tenants/${slug}/finance/statements`,
    request,
  })
}

/** The type to send for a file the browser gave none: `.xlsx` is a spreadsheet, anything else a PDF. */
function contentTypeOf(file: File): string {
  return /\.xlsx$/i.test(file.name) ? XLSX_CONTENT_TYPE : 'application/pdf'
}

/**
 * Uploads one statement PDF, or one holdings export (`.xlsx`) to a broker
 * account. The body is the file itself, sent with the file's own type (the
 * client's JSON header would be refused), with a
 * timeout past the client's 30 seconds. The answer is HTTP 201 for a new
 * statement and 200 with `duplicate: true` for a file already imported.
 * @param slug - The household.
 */
export function useUploadStatement(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ accountId, file }: { accountId: string; file: File }) =>
      unwrap(
        await apiClient.post<ApiSuccess<UploadedStatement>>(
          `/tenants/${slug}/finance/accounts/${accountId}/statements`,
          file,
          {
            headers: {
              'Content-Type':
                file.type === '' || file.type === 'application/octet-stream'
                  ? contentTypeOf(file)
                  : file.type,
            },
            timeout: STATEMENT_UPLOAD_TIMEOUT_MS,
          }
        )
      ),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: financeKeys.statements(slug) }),
        queryClient.invalidateQueries({ queryKey: financeKeys.holdings(slug) }),
      ]),
  })
}

/**
 * Reads a statement again, from `password_needed`, `failed`, `unsupported`,
 * or `parsing` once it has stalled.
 * @param slug - The household.
 */
export function useRetryStatement(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (statementId: string) =>
      unwrap(
        await apiClient.post<ApiSuccess<FinanceStatement>>(
          `/tenants/${slug}/finance/statements/${statementId}/retry`
        )
      ),
    /** Settled, not success: a 409 means the statement moved on, so the list is stale. */
    onSettled: () => queryClient.invalidateQueries({ queryKey: financeKeys.statements(slug) }),
  })
}
