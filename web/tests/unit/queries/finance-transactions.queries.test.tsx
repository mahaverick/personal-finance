import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { http } from 'msw'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { financeKeys } from '@/queries/finance-keys.queries'
import { useUpdateTransaction } from '@/queries/finance-transactions.queries'
import { ok } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'

describe('useUpdateTransaction', () => {
  let client: QueryClient

  /** Provides the per-test `client` to the hook under test. */
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  it('marks budgets and spend targets stale with the transactions and summary', async () => {
    server.use(http.patch('/api/v1/tenants/acme/finance/transactions/:id', () => ok({ id: 't1' })))
    client.setQueryData([...financeKeys.transactions('acme'), 'list', {}], 1)
    client.setQueryData([...financeKeys.summary('acme'), '2026-11-01', '2026-11-30'], 1)
    client.setQueryData([...financeKeys.budgets('acme'), '2026-11'], 1)
    client.setQueryData(financeKeys.spendTargets('acme'), 1)
    client.setQueryData([...financeKeys.forecast('acme'), 90], 1)
    client.setQueryData(financeKeys.expectedItems('acme'), 1)
    client.setQueryData(financeKeys.accounts('acme'), 1)
    const { result } = renderHook(() => useUpdateTransaction('acme'), { wrapper })

    await act(() => result.current.mutateAsync({ id: 't1', body: { memberId: null } }))

    /** Whether the cached query under `key` is marked stale. */
    const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated
    expect(stale([...financeKeys.transactions('acme'), 'list', {}])).toBe(true)
    expect(stale([...financeKeys.summary('acme'), '2026-11-01', '2026-11-30'])).toBe(true)
    expect(stale([...financeKeys.budgets('acme'), '2026-11'])).toBe(true)
    expect(stale(financeKeys.spendTargets('acme'))).toBe(true)
    expect(stale([...financeKeys.forecast('acme'), 90])).toBe(true)
    expect(stale(financeKeys.expectedItems('acme'))).toBe(true)
    expect(stale(financeKeys.accounts('acme'))).toBe(false)
  })
})
