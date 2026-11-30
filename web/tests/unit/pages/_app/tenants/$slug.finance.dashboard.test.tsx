import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { MembershipRole } from '@/constants/roles'
import { resetSessionForTests } from '@/http/session'
import { queryClient, ROUTER_DEFAULTS } from '@/router'
import { routeTree } from '@/routeTree.gen'
import { useAuthStore } from '@/states/auth.store'
import {
  CATEGORY_IDS,
  FINANCE_ACCOUNTS,
  FINANCE_CATEGORIES,
  FINANCE_MEMBERS,
  FINANCE_SUMMARY,
  FINANCE_TRANSACTIONS,
  STATEMENT_IDS,
  testStatement,
  TRANSACTION_IDS,
} from '@/tests/fixtures/finance'
import { TENANT_ID } from '@/tests/fixtures/ids'
import { listPage } from '@/tests/fixtures/list-page'
import { ok, tenantDetail, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'
import type { FinanceStatement, FinanceSummary } from '@/types/finance.types'

const TENANT = {
  id: TENANT_ID,
  name: 'Acme Corp',
  slug: 'acme',
  description: null,
  logo: null,
  website: null,
  lifecycleState: 'active',
  deletedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const FINANCE = '/api/v1/tenants/acme/finance'

/** Serves the household to a member of `role`. */
function mockHousehold({
  role = 'owner',
  summary = FINANCE_SUMMARY,
  statements = [],
}: {
  role?: MembershipRole
  summary?: FinanceSummary
  statements?: FinanceStatement[]
} = {}) {
  const summaryRequests: URL[] = []
  const statementRequests: URL[] = []
  server.use(
    http.get('/api/v1/tenants', () =>
      ok(
        listPage([
          { tenant: TENANT, role, isPlatform: false, joinedAt: '2026-01-01T00:00:00.000Z' },
        ]),
        'Tenants.'
      )
    ),
    http.get('/api/v1/tenants/acme', () => ok(tenantDetail(TENANT, role), 'Tenant.')),
    http.get(`${FINANCE}/members`, () => ok(FINANCE_MEMBERS, 'People.')),
    http.get(`${FINANCE}/accounts`, () => ok(FINANCE_ACCOUNTS, 'Accounts.')),
    http.get(`${FINANCE}/categories`, () => ok(FINANCE_CATEGORIES, 'Categories.')),
    http.get(`${FINANCE}/statements`, ({ request }) => {
      statementRequests.push(new URL(request.url))
      return ok(listPage(statements), 'Statements.')
    }),
    http.get(`${FINANCE}/summary`, ({ request }) => {
      summaryRequests.push(new URL(request.url))
      return ok(summary, 'Summary.')
    }),
    http.get(`${FINANCE}/transactions`, () => ok(listPage(FINANCE_TRANSACTIONS), 'Transactions.'))
  )
  return { summaryRequests, statementRequests }
}

/** Renders the app at `path`. */
function renderAppAt(path: string) {
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
    ...ROUTER_DEFAULTS,
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  )
  return router
}

beforeEach(() => {
  resetSessionForTests()
  queryClient.clear()
  useAuthStore.setState({
    accessToken: 'access-token',
    user: testUser,
    isAuthenticated: true,
    isBootstrapped: true,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the household Overview page', () => {
  it('opens on Overview and asks for this month on 28 Nov 2026', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 28, 12))
    const { summaryRequests } = mockHousehold()
    renderAppAt('/tenants/acme/finance')

    await screen.findByRole('heading', { level: 2, name: 'Overview' })
    await waitFor(() => expect(summaryRequests).toHaveLength(1))
    expect(summaryRequests[0]?.searchParams.get('from')).toBe('2026-11-01')
    expect(summaryRequests[0]?.searchParams.get('to')).toBe('2026-11-30')
    const sections = screen.getByRole('navigation', { name: 'Household finance sections' })
    expect(within(sections).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page'
    )
  })

  it('shows the four figures in rupees', async () => {
    mockHousehold()
    renderAppAt('/tenants/acme/finance?from=2026-11-01&to=2026-11-30')

    expect(await screen.findByTestId('spend-value')).toHaveTextContent('₹45,500.00')
    expect(screen.getByTestId('income-value')).toHaveTextContent('₹1,29,556.90')
    expect(screen.getByTestId('saved-value')).toHaveTextContent('₹84,056.90')
    expect(screen.getByTestId('interest-value')).toHaveTextContent('₹350.00')
  })

  it('interest card turns red when > 0', async () => {
    mockHousehold()
    renderAppAt('/tenants/acme/finance?from=2026-11-01&to=2026-11-30')

    const interest = await screen.findByTestId('interest-value')
    expect(interest).toHaveTextContent('₹350.00')
    expect(interest).toHaveClass('text-destructive')
    expect(screen.getByTestId('spend-value')).not.toHaveClass('text-destructive')
  })

  it('leaves the interest card plain at zero', async () => {
    mockHousehold({ summary: { ...FINANCE_SUMMARY, interestAndFeesMinor: 0 } })
    renderAppAt('/tenants/acme/finance?from=2026-11-01&to=2026-11-30')

    const interest = await screen.findByTestId('interest-value')
    expect(interest).toHaveTextContent('₹0.00')
    expect(interest).not.toHaveClass('text-destructive')
  })

  it('gives each chart a text alternative and lists people and merchants', async () => {
    mockHousehold()
    renderAppAt('/tenants/acme/finance?from=2026-11-01&to=2026-11-30')

    const byCategory = await screen.findByRole('table', { name: 'Spend by category' })
    expect(within(byCategory).getByText('Groceries')).toBeInTheDocument()
    expect(within(byCategory).getByText('Uncategorised')).toBeInTheDocument()
    expect(within(byCategory).getByText('₹25,000.00')).toBeInTheDocument()
    const byMonth = screen.getByRole('table', { name: 'Spend and income by month' })
    expect(within(byMonth).getByText('Nov 2026')).toBeInTheDocument()
    const people = screen.getByRole('table', { name: 'Spend by person' })
    expect(within(people).getByText('Ada Lovelace')).toBeInTheDocument()
    expect(within(people).getByText('Joint')).toBeInTheDocument()
    const merchants = screen.getByRole('table', { name: 'Top merchants' })
    expect(within(merchants).getByText('BIGBASKET')).toBeInTheDocument()
  })

  it('lists statements that need review or a password in a banner', async () => {
    const { statementRequests } = mockHousehold({
      statements: [
        testStatement(STATEMENT_IDS.review, { status: 'needs_review' }),
        testStatement(STATEMENT_IDS.password, { status: 'password_needed' }),
      ],
    })
    renderAppAt('/tenants/acme/finance?from=2026-11-01&to=2026-11-30')

    const banner = await screen.findByRole('status', { name: 'Statements need attention' })
    expect(within(banner).getByText(/Needs review/)).toBeInTheDocument()
    expect(within(banner).getByText(/Password needed/)).toBeInTheDocument()
    expect(within(banner).getByRole('link', { name: 'Open statements' })).toHaveAttribute(
      'href',
      expect.stringContaining('/tenants/acme/finance/statements')
    )
    expect(statementRequests[0]?.searchParams.get('status')).toBe('needs_review,password_needed')
  })

  it('shows no banner when every statement is fine', async () => {
    mockHousehold()
    renderAppAt('/tenants/acme/finance?from=2026-11-01&to=2026-11-30')

    await screen.findByTestId('spend-value')
    expect(screen.queryByRole('status', { name: 'Statements need attention' })).toBeNull()
  })

  it('changes the range from the period picker', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 28, 12))
    const { summaryRequests } = mockHousehold()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance?from=2026-11-01&to=2026-11-30')

    await screen.findByTestId('spend-value')
    await user.click(screen.getByRole('combobox', { name: 'Period' }))
    await user.click(await screen.findByRole('option', { name: 'Last month' }))

    await waitFor(() =>
      expect(summaryRequests.some((url) => url.searchParams.get('from') === '2026-10-01')).toBe(
        true
      )
    )
  })
})

describe('the household Transactions page', () => {
  it('lists the lines with category, person and signed amounts', async () => {
    mockHousehold()
    renderAppAt('/tenants/acme/finance/transactions')

    const salary = await screen.findByRole('listitem', { name: /ACME PAYROLL/ })
    expect(within(salary).getByText('Salary')).toBeInTheDocument()
    expect(within(salary).getByText('Ada Lovelace')).toBeInTheDocument()
    expect(within(salary).getByText('+₹1,29,556.90')).toBeInTheDocument()
    const swiggy = screen.getByRole('listitem', { name: /SWIGGY/ })
    expect(within(swiggy).getByText('-₹450.50')).toBeInTheDocument()
    expect(within(swiggy).getByText('Uncategorised')).toBeInTheDocument()
  })

  it('transfers render muted', async () => {
    mockHousehold()
    renderAppAt('/tenants/acme/finance/transactions')

    const transfer = await screen.findByRole('listitem', { name: /OWN ACCOUNT/ })
    expect(transfer).toHaveAttribute('data-muted', 'true')
    expect(transfer).toHaveClass('text-muted-foreground')
    expect(within(transfer).getByText('Transfer')).toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: /SWIGGY/ })).not.toHaveAttribute('data-muted')
  })

  it('edit with rule checkbox sends createRule', async () => {
    mockHousehold()
    let sent: unknown
    server.use(
      http.patch(`${FINANCE}/transactions/${TRANSACTION_IDS.swiggy}`, async ({ request }) => {
        sent = await request.json()
        return ok({ ...FINANCE_TRANSACTIONS[0], categoryId: CATEGORY_IDS.dining }, 'Saved.')
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/transactions')

    await user.click(await screen.findByRole('button', { name: 'Edit SWIGGY' }))
    const sheet = await screen.findByRole('dialog', { name: 'Edit transaction' })
    await user.click(within(sheet).getByRole('combobox', { name: 'Category' }))
    await user.click(await screen.findByRole('option', { name: 'Dining' }))
    await user.click(within(sheet).getByRole('checkbox', { name: /Always categorise/ }))
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(sent).toEqual({
        categoryId: CATEGORY_IDS.dining,
        createRule: { pattern: 'SWIGGY' },
      })
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Edit transaction' })).toBeNull()
    )
  })

  it('not a transfer sends notTransfer, and only a transfer offers it', async () => {
    mockHousehold()
    let sent: unknown
    server.use(
      http.patch(`${FINANCE}/transactions/${TRANSACTION_IDS.transfer}`, async ({ request }) => {
        sent = await request.json()
        return ok(
          { ...FINANCE_TRANSACTIONS[1], flags: [], transferGroupId: null, notTransfer: true },
          'Saved.'
        )
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/transactions')

    await user.click(await screen.findByRole('button', { name: 'Edit SWIGGY' }))
    const plain = await screen.findByRole('dialog', { name: 'Edit transaction' })
    expect(within(plain).queryByRole('checkbox', { name: 'Not a transfer' })).toBeNull()
    await user.click(within(plain).getByRole('button', { name: 'Cancel' }))

    await user.click(await screen.findByRole('button', { name: 'Edit OWN ACCOUNT' }))
    const sheet = await screen.findByRole('dialog', { name: 'Edit transaction' })
    const box = within(sheet).getByRole('checkbox', { name: 'Not a transfer' })
    expect(box).toHaveAccessibleDescription(/never paired again/)
    await user.click(box)
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(sent).toEqual({ notTransfer: true }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Edit transaction' })).toBeNull()
    )
  })

  it('explains under the category how Transfers and spend categories change the totals', async () => {
    mockHousehold()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/transactions')

    await user.click(await screen.findByRole('button', { name: 'Edit SWIGGY' }))
    const sheet = await screen.findByRole('dialog', { name: 'Edit transaction' })

    expect(within(sheet).getByRole('combobox', { name: 'Category' })).toHaveAccessibleDescription(
      /Transfers takes this line out of spending.*spend category.*counts it as spending/
    )
  })

  it('sends only the note when only the note changed', async () => {
    mockHousehold()
    let sent: unknown
    server.use(
      http.patch(`${FINANCE}/transactions/${TRANSACTION_IDS.swiggy}`, async ({ request }) => {
        sent = await request.json()
        return ok({ ...FINANCE_TRANSACTIONS[0], note: 'Team lunch' }, 'Saved.')
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/transactions')

    await user.click(await screen.findByRole('button', { name: 'Edit SWIGGY' }))
    const sheet = await screen.findByRole('dialog', { name: 'Edit transaction' })
    expect(within(sheet).queryByRole('checkbox', { name: /Always categorise/ })).toBeNull()
    await user.type(within(sheet).getByRole('textbox', { name: 'Note' }), 'Team lunch')
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(sent).toEqual({ note: 'Team lunch' }))
  })

  it('gives viewers no edit controls', async () => {
    mockHousehold({ role: 'viewer' })
    renderAppAt('/tenants/acme/finance/transactions')

    await screen.findByRole('listitem', { name: /SWIGGY/ })
    expect(screen.queryByRole('button', { name: 'Edit SWIGGY' })).toBeNull()
  })

  it('sends the period and Uncategorised filters from the URL', async () => {
    const requests: URL[] = []
    mockHousehold()
    server.use(
      http.get(`${FINANCE}/transactions`, ({ request }) => {
        requests.push(new URL(request.url))
        return ok(listPage([]), 'Transactions.')
      })
    )
    renderAppAt(
      '/tenants/acme/finance/transactions?from=2026-04-01&to=2027-03-31&uncategorised=true'
    )

    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    const params = requests[0]?.searchParams
    expect(params?.get('from')).toBe('2026-04-01')
    expect(params?.get('to')).toBe('2027-03-31')
    expect(params?.get('uncategorised')).toBe('true')
  })
})
