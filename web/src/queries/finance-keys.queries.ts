/**
 * @file The household finance query keys, and the refresh a statement
 * notification asks for. Apart from the queries so the notification stream
 * can import them without the HTTP client's whole query layer.
 */
import type { QueryClient } from '@tanstack/react-query'
import { FINANCE_STATEMENT_NOTIFICATION_TYPES } from '@/constants/finance'

/**
 * The finance keys, under the tenant's detail key (`['tenants', slug]`), so
 * `dropTenantCache` removes them with the rest when the household goes.
 */
export const financeKeys = {
  members: (slug: string) => ['tenants', slug, 'finance', 'members'] as const,
  accounts: (slug: string) => ['tenants', slug, 'finance', 'accounts'] as const,
  statements: (slug: string) => ['tenants', slug, 'finance', 'statements'] as const,
  transactions: (slug: string) => ['tenants', slug, 'finance', 'transactions'] as const,
  categories: (slug: string) => ['tenants', slug, 'finance', 'categories'] as const,
  holdings: (slug: string) => ['tenants', slug, 'finance', 'holdings'] as const,
  budgets: (slug: string) => ['tenants', slug, 'finance', 'budgets'] as const,
  spendTargets: (slug: string) => ['tenants', slug, 'finance', 'spend-targets'] as const,
  forecast: (slug: string) => ['tenants', slug, 'finance', 'forecast'] as const,
  expectedItems: (slug: string) => ['tenants', slug, 'finance', 'expected-items'] as const,
  summary: (slug: string) => ['tenants', slug, 'finance', 'summary'] as const,
  overdue: (slug: string) => ['tenants', slug, 'finance', 'statements', 'overdue'] as const,
  settings: (slug: string) => ['tenants', slug, 'finance', 'settings'] as const,
}

/** The finance resources a statement import changes: the statements, the lines read from them, the totals, the holdings, the budgets and targets measured on those lines, and the forecast and the expected items it is built from. */
const STATEMENT_DEPENDENTS: readonly unknown[] = [
  'statements',
  'transactions',
  'summary',
  'holdings',
  'budgets',
  'spend-targets',
  'forecast',
  'expected-items',
]

/**
 * Marks every cached statement, transaction, summary, holdings, budget, spend target, forecast and expected item query of every household stale. The stream's
 * frame names no household, and a refetch of a query nobody has open costs nothing.
 * @param queryClient - The app's query client.
 */
export function invalidateFinanceStatements(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === 'tenants' &&
      queryKey[2] === 'finance' &&
      STATEMENT_DEPENDENTS.includes(queryKey[3]),
  })
}

/**
 * Whether a stream frame's `data:` says a statement changed.
 * @param data - The frame's raw JSON text.
 * @returns True for `finance_statement_imported` and `finance_statement_needs_attention`.
 */
export function isStatementNotification(data: string): boolean {
  try {
    const parsed: unknown = JSON.parse(data)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'type' in parsed &&
      typeof parsed.type === 'string' &&
      FINANCE_STATEMENT_NOTIFICATION_TYPES.includes(parsed.type)
    )
  } catch {
    return false
  }
}
