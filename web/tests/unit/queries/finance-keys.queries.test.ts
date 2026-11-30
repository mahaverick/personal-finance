import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vite-plus/test'
import {
  financeKeys,
  invalidateFinanceStatements,
  isStatementNotification,
} from '@/queries/finance-keys.queries'

describe('isStatementNotification', () => {
  it('is true for the two statement types and false for anything else', () => {
    expect(isStatementNotification('{"type":"finance_statement_imported"}')).toBe(true)
    expect(isStatementNotification('{"type":"finance_statement_needs_attention"}')).toBe(true)
    expect(isStatementNotification('{"type":"tenant_invitation"}')).toBe(false)
    expect(isStatementNotification('{"type":7}')).toBe(false)
    expect(isStatementNotification('null')).toBe(false)
    expect(isStatementNotification('not json')).toBe(false)
  })
})

describe('invalidateFinanceStatements', () => {
  it('marks the statement, transaction and summary queries of every household stale and leaves the rest', async () => {
    const client = new QueryClient()
    client.setQueryData([...financeKeys.statements('acme'), 'list', {}], 1)
    client.setQueryData([...financeKeys.statements('globex'), 'list', {}], 1)
    client.setQueryData([...financeKeys.transactions('acme'), 'list', {}], 1)
    client.setQueryData([...financeKeys.summary('acme'), '2026-11-01', '2026-11-30'], 1)
    client.setQueryData([...financeKeys.holdings('acme'), null, null], 1)
    client.setQueryData([...financeKeys.budgets('acme'), '2026-11'], 1)
    client.setQueryData(financeKeys.spendTargets('acme'), 1)
    client.setQueryData([...financeKeys.forecast('acme'), 90], 1)
    client.setQueryData(financeKeys.expectedItems('acme'), 1)
    client.setQueryData(financeKeys.accounts('acme'), 1)
    client.setQueryData(financeKeys.categories('acme'), 1)
    client.setQueryData(['tenants', 'acme'], 1)

    await invalidateFinanceStatements(client)

    /** Whether the cached query under `key` is marked stale. */
    const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated
    expect(stale([...financeKeys.statements('acme'), 'list', {}])).toBe(true)
    expect(stale([...financeKeys.statements('globex'), 'list', {}])).toBe(true)
    expect(stale([...financeKeys.transactions('acme'), 'list', {}])).toBe(true)
    expect(stale([...financeKeys.summary('acme'), '2026-11-01', '2026-11-30'])).toBe(true)
    expect(stale([...financeKeys.holdings('acme'), null, null])).toBe(true)
    expect(stale([...financeKeys.budgets('acme'), '2026-11'])).toBe(true)
    expect(stale(financeKeys.spendTargets('acme'))).toBe(true)
    expect(stale([...financeKeys.forecast('acme'), 90])).toBe(true)
    expect(stale(financeKeys.expectedItems('acme'))).toBe(true)
    expect(stale(financeKeys.accounts('acme'))).toBe(false)
    expect(stale(financeKeys.categories('acme'))).toBe(false)
    expect(stale(['tenants', 'acme'])).toBe(false)
  })
})
