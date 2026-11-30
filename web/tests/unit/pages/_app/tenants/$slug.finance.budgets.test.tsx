import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { resetSessionForTests } from '@/http/session'
import { queryClient, ROUTER_DEFAULTS } from '@/router'
import { routeTree } from '@/routeTree.gen'
import { useAuthStore } from '@/states/auth.store'
import {
  ACCOUNT_CARD_ID,
  CATEGORY_IDS,
  FINANCE_ACCOUNTS,
  FINANCE_CATEGORIES,
  FINANCE_MEMBERS,
} from '@/tests/fixtures/finance'
import { TENANT_ID } from '@/tests/fixtures/ids'
import { listPage } from '@/tests/fixtures/list-page'
import { ok, tenantDetail, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'
import type { Budget, BudgetsOverview, SpendTarget } from '@/types/finance.types'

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

/** A budget of invented figures. */
function budget(over: Partial<Budget> = {}): Budget {
  return {
    id: 'b1',
    categoryId: CATEGORY_IDS.groceries,
    categoryName: 'Groceries',
    memberId: null,
    memberName: null,
    amountMinor: 800000,
    warnPct: 80,
    spentMinor: 410000,
    remainingMinor: 390000,
    pct: 51.3,
    expectedByTodayMinor: 450000,
    threeMonthAverageMinor: 725000,
    ...over,
  }
}

/** A spend target of invented figures. */
function target(over: Partial<SpendTarget> = {}): SpendTarget {
  return {
    id: 't1',
    name: 'Card retention',
    accountId: ACCOUNT_CARD_ID,
    accountName: 'Shopping card',
    accountKind: 'credit_card',
    amountMinor: 100000000,
    startsOn: '2026-06-01',
    endsOn: '2027-05-31',
    excludedCategoryIds: [],
    spentMinor: 40000000,
    interestMinor: 0,
    dataThrough: '2026-11-20',
    remainingMinor: 60000000,
    pct: 40,
    monthsLeft: 6,
    requiredMonthlyMinor: 10000000,
    recentMonthlyMinor: 7500000,
    projectedMinor: 85000000,
    status: 'behind',
    hasPeriodData: true,
    awaitingFinalStatement: false,
    ...over,
  }
}

/** A month's overview. */
function overview(over: Partial<BudgetsOverview> = {}): BudgetsOverview {
  return {
    month: '2026-11',
    dataThrough: [
      { accountId: FINANCE_ACCOUNTS[0]!.id, name: 'Salary account', periodEnd: '2026-11-20' },
      { accountId: ACCOUNT_CARD_ID, name: 'Shopping card', periodEnd: '2026-11-20' },
    ],
    uncoveredAccountIds: [],
    partialAccountIds: [],
    budgets: [
      budget(),
      budget({
        id: 'b2',
        categoryId: CATEGORY_IDS.dining,
        categoryName: 'Dining',
        memberId: FINANCE_MEMBERS[0]!.id,
        memberName: 'Ada Lovelace',
        amountMinor: 600000,
        spentMinor: 740000,
        remainingMinor: -140000,
        pct: 123.3,
      }),
    ],
    ...over,
  }
}

/** What the mock server saw. */
interface Seen {
  months: (string | null)[]
  averages: string[]
  posts: unknown[]
  patches: unknown[]
}

/** Serves the household, its budgets (the month asked for) and its targets. */
function mockBudgets(options: {
  role?: 'owner' | 'viewer'
  data?: BudgetsOverview
  targets?: SpendTarget[]
  /** The three-month average per `categoryId|memberId` query; 0 when absent. */
  averages?: Record<string, number>
}): Seen {
  const seen: Seen = { months: [], averages: [], posts: [], patches: [] }
  server.use(
    http.get('/api/v1/tenants', () =>
      ok(
        listPage([
          {
            tenant: TENANT,
            role: options.role ?? 'owner',
            isPlatform: false,
            joinedAt: '2026-01-01T00:00:00.000Z',
          },
        ]),
        'Tenants.'
      )
    ),
    http.get('/api/v1/tenants/acme', () =>
      ok(tenantDetail(TENANT, options.role ?? 'owner'), 'Tenant.')
    ),
    http.get(`${FINANCE}/members`, () => ok(FINANCE_MEMBERS, 'People.')),
    http.get(`${FINANCE}/accounts`, () => ok(FINANCE_ACCOUNTS, 'Accounts.')),
    http.get(`${FINANCE}/categories`, () => ok(FINANCE_CATEGORIES, 'Categories.')),
    http.get(`${FINANCE}/budgets/average`, ({ request }) => {
      const params = new URL(request.url).searchParams
      const key = `${params.get('categoryId')}|${params.get('memberId') ?? ''}`
      seen.averages.push(`${key}|${params.get('month')}`)
      return ok({ threeMonthAverageMinor: options.averages?.[key] ?? 0 }, 'Average.')
    }),
    http.get(`${FINANCE}/budgets`, ({ request }) => {
      const month = new URL(request.url).searchParams.get('month')
      seen.months.push(month)
      const data = options.data ?? overview()
      // Only the current month has a pace to compare with.
      const budgets =
        month === null
          ? data.budgets
          : data.budgets.map((row) => ({ ...row, expectedByTodayMinor: null }))
      return ok({ ...data, budgets, month: month ?? '2026-11' }, 'Budgets.')
    }),
    http.get(`${FINANCE}/spend-targets`, () =>
      ok({ targets: options.targets ?? [target()] }, 'Targets.')
    ),
    http.post(`${FINANCE}/budgets`, async ({ request }) => {
      seen.posts.push(await request.json())
      return ok({ id: 'new' }, 'Created.', 201)
    }),
    http.patch(`${FINANCE}/budgets/b1`, async ({ request }) => {
      seen.patches.push(await request.json())
      return ok({ id: 'b1' }, 'Saved.')
    })
  )
  return seen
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
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-30T06:00:00Z'))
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

describe('the Budgets page', () => {
  it('renders_budgets_and_targets', async () => {
    mockBudgets({})
    renderAppAt('/tenants/acme/finance/budgets')

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Budgets · Nov 2026' })
    ).toBeInTheDocument()
    expect(screen.getByText(/Data through Salary account 20 Nov 2026, Shopping card/)).toBeVisible()
    const groceries = screen.getByRole('progressbar', { name: 'Groceries budget' })
    expect(groceries).toHaveAttribute('aria-valuenow', '51')
    expect(screen.getByText('₹4,100.00 of ₹8,000.00')).toBeInTheDocument()
    expect(screen.getByText('51.3%')).toBeInTheDocument()
    expect(screen.getByText('On pace')).toBeInTheDocument()

    expect(screen.getByRole('heading', { level: 2, name: 'Spend targets' })).toBeInTheDocument()
    expect(await screen.findByText('Behind')).toBeInTheDocument()
    expect(screen.getByText('₹4,00,000.00 of ₹10,00,000.00 (40%)')).toBeInTheDocument()
    expect(screen.getByText(/Needs ₹1,00,000.00\/month/)).toBeInTheDocument()
    expect(screen.getByText(/Projected ₹8,50,000.00/)).toBeInTheDocument()
    expect(
      within(screen.getByRole('navigation', { name: 'Household finance sections' })).getByRole(
        'link',
        { name: 'Budgets' }
      )
    ).toHaveAttribute('aria-current', 'page')
  })

  it('over_budget_label', async () => {
    mockBudgets({})
    renderAppAt('/tenants/acme/finance/budgets')

    const bar = await screen.findByRole('progressbar', { name: 'Dining budget' })
    expect(bar).toHaveAttribute('aria-valuenow', '100')
    expect(bar).toHaveAttribute('aria-valuetext', '123.3% used')
    const row = bar.closest('li')!
    expect(within(row).getByText('Over by ₹1,400.00')).toHaveClass('text-destructive')
    expect(within(row).getByText('₹7,400.00 of ₹6,000.00')).toBeInTheDocument()
  })

  it('month_stepper_changes_query', async () => {
    const seen = mockBudgets({})
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/budgets')
    await screen.findByRole('heading', { name: 'Budgets · Nov 2026' })
    expect(seen.months.at(-1)).toBeNull()
    expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Previous month' }))
    await screen.findByRole('heading', { name: 'Budgets · Oct 2026' })
    expect(seen.months.at(-1)).toBe('2026-10')
    // A past month has no pace, so a budget says how far under it ended.
    expect(await screen.findByText('Under by ₹3,900.00')).toBeInTheDocument()

    await user.click(screen.getByRole('combobox', { name: 'Month' }))
    await user.click(await screen.findByRole('option', { name: 'Aug 2026' }))
    await screen.findByRole('heading', { name: 'Budgets · Aug 2026' })
    expect(seen.months.at(-1)).toBe('2026-08')

    await user.click(screen.getByRole('button', { name: 'Next month' }))
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    await screen.findByRole('heading', { name: 'Budgets · Nov 2026' })
  })

  it('a month that is not YYYY-MM in the URL means the current month', async () => {
    const seen = mockBudgets({})
    renderAppAt('/tenants/acme/finance/budgets?month=2026-13')

    await screen.findByRole('heading', { name: 'Budgets · Nov 2026' })
    expect(seen.months).toEqual([null])
  })

  it('names the accounts with no statement for the month and those it reaches only partly', async () => {
    mockBudgets({
      data: overview({
        uncoveredAccountIds: [ACCOUNT_CARD_ID],
        partialAccountIds: [FINANCE_ACCOUNTS[0]!.id],
        dataThrough: [
          { accountId: FINANCE_ACCOUNTS[0]!.id, name: 'Salary account', periodEnd: '2026-11-20' },
          { accountId: ACCOUNT_CARD_ID, name: 'Shopping card', periodEnd: '2026-10-25' },
        ],
      }),
    })
    renderAppAt('/tenants/acme/finance/budgets')

    expect(
      await screen.findByText('No statement for November 2026 yet for Shopping card.')
    ).toBeInTheDocument()
    expect(
      screen.getByText('Statements reach only 20 Nov 2026 for Salary account.')
    ).toBeInTheDocument()
    expect(screen.queryByText(/Spending is incomplete/)).toBeNull()
  })

  it('says on pace so far while statements are missing in the current month', async () => {
    mockBudgets({
      data: overview({
        partialAccountIds: [ACCOUNT_CARD_ID],
        budgets: [budget(), budget({ id: 'b3', categoryName: 'Fuel', spentMinor: 500000 })],
      }),
    })
    renderAppAt('/tenants/acme/finance/budgets')

    expect(await screen.findByText('On pace so far')).toBeInTheDocument()
    expect(screen.getByText('Ahead of pace so far')).toBeInTheDocument()
    expect(screen.queryByText('On pace')).toBeNull()
  })

  it('says a past month with missing statements without so far', async () => {
    const user = userEvent.setup()
    mockBudgets({ data: overview({ uncoveredAccountIds: [ACCOUNT_CARD_ID] }) })
    renderAppAt('/tenants/acme/finance/budgets')
    await screen.findByText('On pace so far')

    await user.click(screen.getByRole('button', { name: 'Previous month' }))

    expect(await screen.findByText('Under by ₹3,900.00')).toBeInTheDocument()
    expect(screen.queryByText(/so far/)).toBeNull()
  })

  it('viewer_sees_no_edit', async () => {
    mockBudgets({ role: 'viewer' })
    renderAppAt('/tenants/acme/finance/budgets')

    await screen.findByRole('progressbar', { name: 'Groceries budget' })
    await screen.findByText('Behind')
    expect(screen.getByText('Viewers can look at budgets but not change them.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add budget' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add spend target' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull()
  })

  it('edit_budget_offers_average: editing starts from the amount and offers the three-month average', async () => {
    const seen = mockBudgets({})
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/budgets')

    await user.click(await screen.findByRole('button', { name: 'Edit Groceries budget' }))
    const amount = await screen.findByLabelText('Monthly amount (₹)')
    expect(amount).toHaveValue('8000')
    expect(screen.getByText(/last three months averaged ₹7,250\.00/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Use the average' }))
    expect(amount).toHaveValue('7250')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(seen.patches).toEqual([{ amountMinor: 725000 }]))
  })

  it('create_budget_prefills_average: picking a category and person fills the amount', async () => {
    const seen = mockBudgets({
      averages: {
        [`${CATEGORY_IDS.groceries}|`]: 725000,
        [`${CATEGORY_IDS.groceries}|${FINANCE_MEMBERS[0]!.id}`]: 310050,
      },
    })
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/budgets')

    await user.click(await screen.findByRole('button', { name: 'Add budget' }))
    const amount = await screen.findByLabelText('Monthly amount (₹)')
    expect(amount).toHaveValue('')
    await user.click(await screen.findByRole('combobox', { name: 'Category' }))
    await user.click(await screen.findByRole('option', { name: 'Groceries' }))
    await waitFor(() => expect(amount).toHaveValue('7250'))
    expect(seen.averages).toEqual([`${CATEGORY_IDS.groceries}||2026-11`])
    expect(screen.getByText(/last three months averaged ₹7,250\.00/)).toBeInTheDocument()

    await user.click(screen.getByRole('combobox', { name: 'Person' }))
    await user.click(await screen.findByRole('option', { name: 'Ada Lovelace' }))
    await waitFor(() => expect(amount).toHaveValue('3100.50'))
    await user.click(screen.getByRole('button', { name: 'Add budget', hidden: false }))

    await waitFor(() =>
      expect(seen.posts).toEqual([
        {
          categoryId: CATEGORY_IDS.groceries,
          memberId: FINANCE_MEMBERS[0]!.id,
          amountMinor: 310050,
          warnPct: 80,
        },
      ])
    )
  })

  it('create_budget_keeps_a_typed_amount: a later average does not replace it', async () => {
    const seen = mockBudgets({
      averages: { [`${CATEGORY_IDS.groceries}|`]: 725000, [`${CATEGORY_IDS.dining}|`]: 550000 },
    })
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/budgets')

    await user.click(await screen.findByRole('button', { name: 'Add budget' }))
    const amount = await screen.findByLabelText('Monthly amount (₹)')
    await user.type(amount, '5000')
    await user.click(await screen.findByRole('combobox', { name: 'Category' }))
    await user.click(await screen.findByRole('option', { name: 'Groceries' }))
    await waitFor(() => expect(seen.averages).toHaveLength(1))
    await screen.findByText(/last three months averaged ₹7,250\.00/)

    expect(amount).toHaveValue('5000')
  })

  it('adds a budget with the typed rupees as paise', async () => {
    const seen = mockBudgets({})
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/budgets')

    await user.click(await screen.findByRole('button', { name: 'Add budget' }))
    await user.click(await screen.findByRole('combobox', { name: 'Category' }))
    await user.click(await screen.findByRole('option', { name: 'Groceries' }))
    await user.type(screen.getByLabelText('Monthly amount (₹)'), '6,000.50')
    await user.click(screen.getByRole('button', { name: 'Add budget', hidden: false }))

    await waitFor(() =>
      expect(seen.posts).toEqual([
        { categoryId: CATEGORY_IDS.groceries, memberId: null, amountMinor: 600050, warnPct: 80 },
      ])
    )
  })

  it('says a duplicate budget exists', async () => {
    mockBudgets({})
    server.use(
      http.post(`${FINANCE}/budgets`, () =>
        HttpResponse.json(
          {
            success: false,
            message: 'That budget already exists.',
            error: { code: 'BUDGET_EXISTS' },
          },
          { status: 409 }
        )
      )
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/budgets')

    await user.click(await screen.findByRole('button', { name: 'Add budget' }))
    await user.click(await screen.findByRole('combobox', { name: 'Category' }))
    await user.click(await screen.findByRole('option', { name: 'Groceries' }))
    await user.type(screen.getByLabelText('Monthly amount (₹)'), '100')
    await user.click(screen.getByRole('button', { name: 'Add budget', hidden: false }))

    expect(await screen.findByText(/already exists/)).toBeInTheDocument()
  })

  it('target_interest_warning', async () => {
    mockBudgets({
      targets: [target({ interestMinor: 125000, status: 'on_track' })],
    })
    renderAppAt('/tenants/acme/finance/budgets')

    expect(
      await screen.findByText(
        /₹1,250\.00 interest and fees charged on this card in the period — paying in full avoids it\./
      )
    ).toBeInTheDocument()
    expect(screen.getByText('On track')).toBeInTheDocument()
  })

  it('says on this account for a savings account', async () => {
    mockBudgets({
      targets: [
        target({ interestMinor: 125000, accountKind: 'savings', accountName: 'Salary account' }),
      ],
    })
    renderAppAt('/tenants/acme/finance/budgets')

    expect(
      await screen.findByText(/interest and fees charged on this account in the period/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/on this card/)).toBeNull()
  })

  it('target_without_statement_data_says_no_statement_yet', async () => {
    mockBudgets({
      targets: [
        target({
          hasPeriodData: false,
          dataThrough: null,
          spentMinor: 0,
          recentMonthlyMinor: 0,
          projectedMinor: 0,
          pct: 0,
        }),
      ],
    })
    renderAppAt('/tenants/acme/finance/budgets')

    const list = await screen.findByRole('list', { name: 'Spend targets' })
    expect(within(list).getByText('No statement yet')).toBeInTheDocument()
    expect(within(list).queryByText(/Recent /)).toBeNull()
    expect(within(list).queryByText(/Projected /)).toBeNull()
    expect(within(list).queryByText('Behind')).toBeNull()
    expect(within(list).getByText('Awaiting statement')).toBeInTheDocument()
  })

  it('keeps the not started and ended short badges without statement data', async () => {
    mockBudgets({
      targets: [
        target({
          status: 'not_started',
          hasPeriodData: false,
          spentMinor: 0,
          recentMonthlyMinor: 0,
          projectedMinor: 0,
          pct: 0,
        }),
        target({
          id: 't2',
          name: 'Old target',
          status: 'ended_short',
          hasPeriodData: false,
          awaitingFinalStatement: true,
          dataThrough: null,
          requiredMonthlyMinor: null,
        }),
      ],
    })
    renderAppAt('/tenants/acme/finance/budgets')

    const list = await screen.findByRole('list', { name: 'Spend targets' })
    const [notStarted, ended] = within(list).getAllByRole('listitem')
    expect(within(notStarted!).getByText('Not started')).toBeInTheDocument()
    expect(within(notStarted!).getByText('Needs ₹1,00,000.00/month')).toBeInTheDocument()
    expect(within(notStarted!).queryByText('Awaiting statement')).toBeNull()
    expect(within(ended!).getByText('Ended short')).toBeInTheDocument()
    expect(within(ended!).getByText('waiting for the last statement')).toBeInTheDocument()
    expect(within(ended!).getByText('No statement yet')).toBeInTheDocument()
    expect(within(ended!).queryByText('Awaiting statement')).toBeNull()
  })

  it('ended_short_waiting_for_the_last_statement', async () => {
    mockBudgets({
      targets: [
        target({
          status: 'ended_short',
          awaitingFinalStatement: true,
          requiredMonthlyMinor: null,
          monthsLeft: 0,
        }),
        target({
          id: 't2',
          name: 'Final target',
          status: 'ended_short',
          requiredMonthlyMinor: null,
        }),
      ],
    })
    renderAppAt('/tenants/acme/finance/budgets')

    const list = await screen.findByRole('list', { name: 'Spend targets' })
    const rows = within(list).getAllByRole('listitem')
    expect(within(rows[0]!).getByText('Ended short')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('waiting for the last statement')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Ended short')).toBeInTheDocument()
    expect(within(rows[1]!).queryByText('waiting for the last statement')).toBeNull()
  })

  it('shows no interest warning when none was charged', async () => {
    mockBudgets({})
    renderAppAt('/tenants/acme/finance/budgets')

    await screen.findByText('Behind')
    expect(screen.queryByText(/interest and fees charged/)).toBeNull()
  })

  it('says so when there are no budgets or targets', async () => {
    mockBudgets({ data: overview({ budgets: [] }), targets: [] })
    renderAppAt('/tenants/acme/finance/budgets')

    expect(await screen.findByText(/No budgets yet\./)).toBeInTheDocument()
    expect(await screen.findByText(/No spend targets yet\./)).toBeInTheDocument()
  })
})
