import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { resetSessionForTests } from '@/http/session'
import { queryClient, ROUTER_DEFAULTS } from '@/router'
import { routeTree } from '@/routeTree.gen'
import { useAuthStore } from '@/states/auth.store'
import { FINANCE_ACCOUNTS, FINANCE_MEMBERS } from '@/tests/fixtures/finance'
import { TENANT_ID } from '@/tests/fixtures/ids'
import { listPage } from '@/tests/fixtures/list-page'
import { ok, tenantDetail, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'
import type { Holding, HoldingsAccount, HoldingsView } from '@/types/finance.types'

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

/** A holding of invented figures. */
function holding(symbol: string, over: Partial<Holding> = {}): Holding {
  return {
    isin: `INE000${symbol}`,
    symbol,
    assetClass: 'equity',
    sector: 'Retail',
    instrumentType: 'Equity',
    quantity: '10',
    quantityLongTerm: '10',
    quantityPledged: '0',
    quantityDiscrepant: '0',
    averagePriceMinor: 10000,
    lastPriceMinor: 12000,
    investedMinor: 100000,
    presentMinor: 120000,
    pnlMinor: 20000,
    pnlPct: 20,
    sharePct: 50,
    parts: [],
    ...over,
  }
}

/** A broker account's snapshot. */
function account(over: Partial<HoldingsAccount> = {}): HoldingsAccount {
  return {
    accountId: 'a1',
    name: 'Zerodha',
    ownerMemberId: FINANCE_MEMBERS[0]!.id,
    ownerName: 'Ada Lovelace',
    asOf: '2026-11-30',
    stale: false,
    needsReview: false,
    mismatchMinor: 0,
    ...over,
  }
}

const TOTALS = { investedMinor: 200000, presentMinor: 240000, pnlMinor: 40000, pnlPct: 20 }

/** A view of two stocks and one fund. */
function view(over: Partial<HoldingsView> = {}): HoldingsView {
  return {
    asOf: '2026-11-30',
    dates: ['2026-11-30', '2026-10-31'],
    accounts: [account()],
    totals: {
      equity: { ...TOTALS, investedMinor: 150000, presentMinor: 170000, pnlMinor: 20000 },
      mutual_funds: {
        ...TOTALS,
        investedMinor: 50000,
        presentMinor: 70000,
        pnlMinor: -5000,
        pnlPct: -2.5,
      },
      total: TOTALS,
    },
    rows: [
      holding('TESTCO', { presentMinor: 120000 }),
      holding('FAKESHOP', { presentMinor: 50000, pnlMinor: -3000, pnlPct: -5 }),
      holding('FUNDX', {
        assetClass: 'mutual_fund',
        instrumentType: 'Growth',
        presentMinor: 70000,
        quantity: '12.345',
      }),
    ],
    ...over,
  }
}

/** Serves the household and its holdings, and notes each holdings request's query string. */
function mockHoldings(data: HoldingsView) {
  const requests: URL[] = []
  server.use(
    http.get('/api/v1/tenants', () =>
      ok(
        listPage([
          {
            tenant: TENANT,
            role: 'owner',
            isPlatform: false,
            joinedAt: '2026-01-01T00:00:00.000Z',
          },
        ]),
        'Tenants.'
      )
    ),
    http.get('/api/v1/tenants/acme', () => ok(tenantDetail(TENANT, 'owner'), 'Tenant.')),
    http.get(`${FINANCE}/members`, () => ok(FINANCE_MEMBERS, 'People.')),
    http.get(`${FINANCE}/accounts`, () => ok(FINANCE_ACCOUNTS, 'Accounts.')),
    http.get(`${FINANCE}/holdings`, ({ request }) => {
      requests.push(new URL(request.url))
      return ok(data, 'Holdings.')
    })
  )
  return requests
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

describe('the Holdings page', () => {
  it('renders_totals_and_sections', async () => {
    mockHoldings(view())
    renderAppAt('/tenants/acme/finance/holdings')

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Holdings · as of 30 Nov 2026' })
    ).toBeInTheDocument()
    expect(screen.getByText('Invested ₹2,000.00')).toBeInTheDocument()
    expect(screen.getByText('Gain +₹400.00 (+20.00%)')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Stocks (2)' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Mutual funds (1)' })).toBeInTheDocument()
    expect(screen.getByText('Gain −₹50.00 (−2.50%)')).toBeInTheDocument()

    const stocks = screen.getByRole('table', { name: 'Stocks' })
    const names = within(stocks)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]!.textContent)
    expect(names).toEqual(['TESTCO', 'FAKESHOP'])
    expect(within(stocks).getByText('−₹30.00')).toBeInTheDocument()
    expect(within(stocks).queryByRole('columnheader', { name: 'Pledged' })).toBeNull()
    expect(screen.getByRole('table', { name: 'Mutual funds' })).toBeInTheDocument()
    expect(screen.getByText('12.345')).toBeInTheDocument()
  })

  it('sorts a column and says so in aria-sort', async () => {
    mockHoldings(view())
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/holdings')
    const stocks = await screen.findByRole('table', { name: 'Stocks' })

    expect(within(stocks).getByRole('columnheader', { name: 'Current' })).toHaveAttribute(
      'aria-sort',
      'descending'
    )
    await user.click(within(stocks).getByRole('button', { name: 'Name' }))

    expect(within(stocks).getByRole('columnheader', { name: 'Name' })).toHaveAttribute(
      'aria-sort',
      'ascending'
    )
    expect(within(stocks).getAllByRole('row')[1]).toHaveTextContent('FAKESHOP')
  })

  it('shows the pledged column when a row has pledged shares', async () => {
    mockHoldings(view({ rows: [holding('TESTCO', { quantityPledged: '3' })] }))
    renderAppAt('/tenants/acme/finance/holdings')

    const stocks = await screen.findByRole('table', { name: 'Stocks' })
    expect(within(stocks).getByRole('columnheader', { name: 'Pledged' })).toBeInTheDocument()
  })

  it('person_filter_changes_query_key', async () => {
    const requests = mockHoldings(view())
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/holdings')
    await screen.findByRole('heading', { name: 'Stocks (2)' })
    expect(requests.at(-1)?.searchParams.get('memberId')).toBeNull()

    await user.click(screen.getByRole('combobox', { name: 'Person' }))
    await user.click(await screen.findByRole('option', { name: 'Cleo Dane' }))

    await waitFor(() =>
      expect(requests.at(-1)?.searchParams.get('memberId')).toBe(FINANCE_MEMBERS[1]!.id)
    )
  })

  it('stale_and_review_banners', async () => {
    mockHoldings(
      view({
        accounts: [
          account({ stale: true, asOf: '2026-09-01' }),
          account({
            accountId: 'a2',
            name: 'Kite',
            ownerName: 'Cleo Dane',
            needsReview: true,
            mismatchMinor: 12300,
          }),
        ],
      })
    )
    renderAppAt('/tenants/acme/finance/holdings')

    const stale = await screen.findByText(
      (_, element) =>
        element?.getAttribute('role') === 'status' &&
        /^Zerodha \(Ada Lovelace\) holdings are from 1 Sep 2026\. Upload a new export\.$/.test(
          element.textContent ?? ''
        )
    )
    expect(stale).toBeInTheDocument()
    expect(
      screen.getByText(/Kite’s export doesn’t add up to its own totals \(off by ₹123\.00\)/)
    ).toBeInTheDocument()
    expect(screen.getByText('Needs review')).toBeInTheDocument()
    expect(screen.getByText('These holdings are from different days')).toBeInTheDocument()
  })

  it('merged_row_expands_to_parts', async () => {
    mockHoldings(
      view({
        accounts: [account(), account({ accountId: 'a2', name: 'Kite', ownerName: 'Cleo Dane' })],
        rows: [
          holding('TESTCO', {
            quantity: '15',
            parts: [
              {
                accountId: 'a1',
                ownerMemberId: null,
                quantity: '10',
                investedMinor: 1,
                presentMinor: 2,
              },
              {
                accountId: 'a2',
                ownerMemberId: null,
                quantity: '5',
                investedMinor: 3,
                presentMinor: 4,
              },
            ],
          }),
        ],
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/holdings')

    const opener = await screen.findByRole('button', { name: 'Show parts of TESTCO' })
    expect(screen.queryByRole('list', { name: 'Parts of TESTCO' })).toBeNull()
    await user.click(opener)

    const parts = within(screen.getByRole('list', { name: 'Parts of TESTCO' }))
    expect(opener).toHaveAttribute('aria-expanded', 'true')
    expect(parts.getAllByRole('listitem')).toHaveLength(2)
    expect(parts.getByText('Cleo Dane')).toBeInTheDocument()
  })

  it('empty_state', async () => {
    mockHoldings(view({ asOf: null, dates: [], accounts: [], rows: [] }))
    renderAppAt('/tenants/acme/finance/holdings')

    expect(await screen.findByText('No holdings yet')).toBeInTheDocument()
    expect(screen.getByText(/Download \(XLSX\)/)).toBeInTheDocument()
    for (const link of screen.getAllByRole('link', { name: 'Accounts' })) {
      expect(link).toHaveAttribute('href', '/tenants/acme/finance/accounts')
    }
  })
})
