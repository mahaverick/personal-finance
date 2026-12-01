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
  ACCOUNT_CARD_ID,
  ACCOUNT_SAVINGS_ID,
  FINANCE_ACCOUNTS,
  FINANCE_CATEGORIES,
  FINANCE_EXPECTED_ITEMS,
  FINANCE_FORECAST,
  FINANCE_MEMBERS,
  FINANCE_SUMMARY,
  testStatement,
} from '@/tests/fixtures/finance'
import { TENANT_ID } from '@/tests/fixtures/ids'
import { listPage } from '@/tests/fixtures/list-page'
import { fail, ok, tenantDetail, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'
import type { Forecast } from '@/types/finance.types'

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

const SETTINGS = {
  aiCategorisationEnabled: false,
  largeTransactionMinor: 5000000,
  newMerchantMinor: 1000000,
  statementOverdueDays: 40,
  updatedAt: '2026-11-30T00:00:00.000Z',
}

const OVERDUE = {
  accounts: [
    {
      accountId: '81000000-0000-4000-8000-000000000001',
      name: 'Salary account',
      kind: 'savings',
      latestPeriodEnd: '2026-09-30',
      dueSince: '2026-11-10',
    },
  ],
}

/** Serves the household, settings, overdue accounts and a forecast. */
function mockHousehold(
  options: { role?: MembershipRole; overdue?: typeof OVERDUE; forecast?: Forecast } = {}
) {
  const role = options.role ?? 'owner'
  const patches: unknown[] = []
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
    http.get(`${FINANCE}/statements/overdue`, () =>
      ok(options.overdue ?? { accounts: [] }, 'Overdue.')
    ),
    http.get(`${FINANCE}/statements`, () => ok(listPage([]), 'Statements.')),
    http.get(`${FINANCE}/summary`, () => ok(FINANCE_SUMMARY, 'Summary.')),
    http.get(`${FINANCE}/settings`, () => ok(SETTINGS, 'Settings.')),
    http.patch(`${FINANCE}/settings`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      patches.push(body)
      return ok({ ...SETTINGS, ...body }, 'Alert settings saved.')
    }),
    http.get(`${FINANCE}/forecast`, () => ok(options.forecast ?? FINANCE_FORECAST, 'Forecast.')),
    http.get(`${FINANCE}/expected-items`, () => ok({ items: FINANCE_EXPECTED_ITEMS }, 'Items.'))
  )
  return patches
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

describe('the overdue statements banner', () => {
  it('banner_lists_overdue_accounts', async () => {
    mockHousehold({ overdue: OVERDUE })
    renderAppAt('/tenants/acme/finance')

    const banner = await screen.findByRole('status', { name: 'Statements need attention' })
    expect(
      await within(banner).findByText(
        'Salary account: latest statement ends 30 Sep 2026 — upload a newer one.'
      )
    ).toBeVisible()
    expect(within(banner).getByRole('link', { name: 'Open statements' })).toBeVisible()
  })

  it('banner_title_counts_statements_and_overdue_accounts', async () => {
    mockHousehold({ overdue: OVERDUE })
    server.use(
      http.get(`${FINANCE}/statements`, () =>
        ok(
          listPage([
            testStatement('82000000-0000-4000-8000-000000000001', { status: 'needs_review' }),
            testStatement('82000000-0000-4000-8000-000000000002', { status: 'password_needed' }),
          ]),
          'Statements.'
        )
      )
    )
    renderAppAt('/tenants/acme/finance')

    const banner = await screen.findByRole('status', { name: 'Statements need attention' })
    expect(
      await within(banner).findByText('2 statements need attention, 1 account is overdue')
    ).toBeVisible()
  })

  it('banner_title_with_overdue_accounts_only', async () => {
    mockHousehold({
      overdue: {
        accounts: [
          ...OVERDUE.accounts,
          {
            ...OVERDUE.accounts[0]!,
            accountId: ACCOUNT_CARD_ID,
            name: 'Card A',
            kind: 'credit_card',
          },
        ],
      },
    })
    renderAppAt('/tenants/acme/finance')

    const banner = await screen.findByRole('status', { name: 'Statements need attention' })
    expect(await within(banner).findByText('2 accounts are overdue')).toBeVisible()
  })

  it('keeps the overview when the overdue read fails', async () => {
    mockHousehold()
    let asked = false
    server.use(
      http.get(`${FINANCE}/statements/overdue`, () => {
        asked = true
        return fail('Something went wrong.', 500, 'INTERNAL')
      })
    )
    renderAppAt('/tenants/acme/finance')
    expect(await screen.findByRole('heading', { level: 3, name: 'Top merchants' })).toBeVisible()
    await waitFor(() => expect(asked).toBe(true))
    expect(screen.queryByRole('status', { name: 'Statements need attention' })).toBeNull()
  })

  it('shows nothing when no account is overdue', async () => {
    mockHousehold()
    let asked = false
    server.use(
      http.get(`${FINANCE}/statements/overdue`, () => {
        asked = true
        return ok({ accounts: [] }, 'Overdue.')
      })
    )
    renderAppAt('/tenants/acme/finance')
    await screen.findByRole('heading', { level: 2, name: 'Overview' })
    await waitFor(() => expect(asked).toBe(true))
    expect(screen.queryByRole('status', { name: 'Statements need attention' })).toBeNull()
  })
})

describe('the Alert settings card', () => {
  it('settings_card_edit_and_viewer_read_only', async () => {
    const patches = mockHousehold()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderAppAt('/tenants/acme/finance/accounts')

    const card = await screen.findByRole('region', { name: 'Alert settings' })
    const large = await within(card).findByLabelText('Large payment (₹)')
    expect(large).toHaveValue('50000')
    expect(within(card).getByLabelText('New merchant (₹)')).toHaveValue('10000')
    expect(within(card).getByLabelText('Statement overdue after (days)')).toHaveValue('40')

    await user.clear(large)
    await user.type(large, '75000')
    await user.click(within(card).getByRole('button', { name: 'Save alert settings' }))
    await waitFor(() => expect(patches).toEqual([{ largeTransactionMinor: 7500000 }]))
  })

  it('shows the card as text to a viewer', async () => {
    mockHousehold({ role: 'viewer' })
    renderAppAt('/tenants/acme/finance/accounts')

    const card = await screen.findByRole('region', { name: 'Alert settings' })
    expect(await within(card).findByText('₹50,000.00')).toBeVisible()
    expect(within(card).getByText('₹10,000.00')).toBeVisible()
    expect(within(card).getByText('40 days')).toBeVisible()
    expect(within(card).queryByRole('textbox')).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Save alert settings' })).toBeNull()
  })

  it('settings_validation_messages', async () => {
    const patches = mockHousehold()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderAppAt('/tenants/acme/finance/accounts')

    const card = await screen.findByRole('region', { name: 'Alert settings' })
    const large = await within(card).findByLabelText('Large payment (₹)')
    const merchant = within(card).getByLabelText('New merchant (₹)')
    const days = within(card).getByLabelText('Statement overdue after (days)')
    const save = within(card).getByRole('button', { name: 'Save alert settings' })

    await user.clear(large)
    await user.type(large, 'abc')
    await user.click(save)
    expect(
      await within(card).findByText('Enter an amount in rupees, more than zero.')
    ).toBeVisible()

    await user.clear(large)
    await user.type(large, '5000')
    await user.click(save)
    expect(
      await within(card).findByText('Must not be more than the large payment amount.')
    ).toBeVisible()

    await user.clear(large)
    await user.type(large, '50000')
    await user.clear(days)
    await user.type(days, '10')
    await user.click(save)
    expect(await within(card).findByText('Enter a whole number from 20 to 120.')).toBeVisible()
    expect(merchant).toBeVisible()
    expect(patches).toEqual([])
  })

  it('shows the server refusal', async () => {
    mockHousehold()
    server.use(
      http.patch(`${FINANCE}/settings`, () =>
        fail('Alert settings are not available right now.', 503, 'MAINTENANCE')
      )
    )
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderAppAt('/tenants/acme/finance/accounts')
    const card = await screen.findByRole('region', { name: 'Alert settings' })
    const days = await within(card).findByLabelText('Statement overdue after (days)')
    await user.clear(days)
    await user.type(days, '45')
    await user.click(within(card).getByRole('button', { name: 'Save alert settings' }))
    expect(await screen.findByText('Alert settings are not available right now.')).toBeVisible()
  })
})

describe('the Planning income note', () => {
  const NONE =
    'Your income isn’t in this forecast yet — confirm or add your salary. Shortfall alerts start once it is.'
  const PENDING = 'Suggested income isn’t in this forecast yet — review the suggestions below.'

  it.each([
    ['suggestions_pending', PENDING],
    ['none_confirmed', NONE],
    ['ok', null],
  ] as const)('planning_income_note_variants (%s)', async (incomeStatus, note) => {
    mockHousehold({ forecast: { ...FINANCE_FORECAST, incomeStatus } })
    renderAppAt('/tenants/acme/finance/planning')
    await screen.findByRole('region', { name: 'Salary account forecast' })
    if (note !== null) expect(await screen.findByText(note)).toBeVisible()
    for (const other of [NONE, PENDING].filter((text) => text !== note)) {
      expect(screen.queryByText(other)).toBeNull()
    }
  })
})

describe('the statement reminders toggle', () => {
  it('statement_reminders_toggle_sends_the_change', async () => {
    mockHousehold()
    let body: unknown
    server.use(
      http.patch(`${FINANCE}/accounts/${ACCOUNT_SAVINGS_ID}`, async ({ request }) => {
        body = await request.json()
        return ok({ ...FINANCE_ACCOUNTS[0], statementRemindersEnabled: false }, 'Account saved.')
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/accounts')

    const salary = await screen.findByRole('listitem', { name: /Salary account/ })
    await user.click(within(salary).getByRole('button', { name: 'Edit' }))
    const toggle = await within(salary).findByRole('switch', { name: 'Statement reminders' })
    expect(toggle).toBeChecked()
    await user.click(toggle)
    await user.click(within(salary).getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(body).toEqual({ statementRemindersEnabled: false }))
  })

  it('statement_reminders_off_is_shown_and_viewer_cannot_change_it', async () => {
    mockHousehold({ role: 'viewer' })
    server.use(
      http.get(`${FINANCE}/accounts`, () =>
        ok(
          [{ ...FINANCE_ACCOUNTS[0], statementRemindersEnabled: false }, FINANCE_ACCOUNTS[1]],
          'Accounts.'
        )
      )
    )
    renderAppAt('/tenants/acme/finance/accounts')

    const salary = await screen.findByRole('listitem', { name: /Salary account/ })
    expect(within(salary).getByText('Statement reminders off')).toBeVisible()
    const card = screen.getByRole('listitem', { name: /Regalia/ })
    expect(within(card).queryByText('Statement reminders off')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Statement reminders' })).toBeNull()
  })
})
