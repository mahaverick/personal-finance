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
  ACCOUNT_SAVINGS_ID,
  FINANCE_ACCOUNTS,
  FINANCE_CATEGORIES,
  FINANCE_EXPECTED_ITEMS,
  FINANCE_FORECAST,
  FINANCE_MEMBERS,
  salaryForecast,
} from '@/tests/fixtures/finance'
import { TENANT_ID } from '@/tests/fixtures/ids'
import { listPage } from '@/tests/fixtures/list-page'
import { ok, tenantDetail, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'
import type { ExpectedItem, Forecast } from '@/types/finance.types'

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

/** What the mock server saw. */
interface Seen {
  forecastCalls: string[]
  itemCalls: string[]
  posts: unknown[]
  patches: { id: string; body: unknown }[]
  deletes: string[]
  detects: number
}

/** Serves the household, its forecast and its expected items. */
function mockPlanning(
  options: {
    role?: 'owner' | 'viewer'
    forecast?: Forecast
    items?: ExpectedItem[]
    suggestedByDetect?: number
  } = {}
): Seen {
  const seen: Seen = {
    forecastCalls: [],
    itemCalls: [],
    posts: [],
    patches: [],
    deletes: [],
    detects: 0,
  }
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
    http.get(`${FINANCE}/accounts`, () => ok(FINANCE_ACCOUNTS, 'Accounts.')),
    http.get(`${FINANCE}/categories`, () => ok(FINANCE_CATEGORIES, 'Categories.')),
    http.get(`${FINANCE}/members`, () => ok(FINANCE_MEMBERS, 'People.')),
    http.get(`${FINANCE}/forecast`, ({ request }) => {
      seen.forecastCalls.push(new URL(request.url).search)
      return ok(options.forecast ?? FINANCE_FORECAST, 'Forecast.')
    }),
    http.get(`${FINANCE}/expected-items`, ({ request }) => {
      seen.itemCalls.push(new URL(request.url).search)
      return ok({ items: options.items ?? FINANCE_EXPECTED_ITEMS }, 'Items.')
    }),
    http.post(`${FINANCE}/expected-items/detect`, () => {
      seen.detects += 1
      return ok({ suggested: options.suggestedByDetect ?? 0 }, 'Done.')
    }),
    http.post(`${FINANCE}/expected-items`, async ({ request }) => {
      seen.posts.push(await request.json())
      return ok({ id: 'new' }, 'Created.', 201)
    }),
    http.patch(`${FINANCE}/expected-items/:id`, async ({ request, params }) => {
      seen.patches.push({ id: String(params.id), body: await request.json() })
      return ok({ id: String(params.id) }, 'Saved.')
    }),
    http.delete(`${FINANCE}/expected-items/:id`, ({ params }) => {
      seen.deletes.push(String(params.id))
      return new HttpResponse(null, { status: 204 })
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

const GYM = FINANCE_EXPECTED_ITEMS[1]!
const RENT = FINANCE_EXPECTED_ITEMS[0]!

describe('the Planning page', () => {
  it('renders_forecast_and_warnings', async () => {
    const seen = mockPlanning()
    renderAppAt('/tenants/acme/finance/planning')

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Planning · next 90 days' })
    ).toBeInTheDocument()
    expect(seen.forecastCalls).toEqual(['?days=90'])
    expect(
      within(screen.getByRole('navigation', { name: 'Household finance sections' })).getByRole(
        'link',
        { name: 'Planning' }
      )
    ).toHaveAttribute('aria-current', 'page')

    const card = await screen.findByRole('region', { name: 'Salary account forecast' })
    // Where the figures start, and that the stretch up to today is a guess.
    expect(within(card).getByText(/From your last statement on 20 Nov 2026/)).toBeVisible()
    expect(within(card).getByText(/20 Nov 2026 to today is estimated/)).toBeVisible()
    const summary = within(card).getByLabelText('Salary account summary')
    expect(within(summary).getByText('₹1,20,000.00')).toBeVisible()
    // The lowest point is the end of the 90 days.
    expect(within(summary).getAllByText('−₹1,27,000.00')).toHaveLength(2)
    // The line goes below zero, which is warned of in words as well as the bill.
    expect(
      within(card).getByText(/Salary account goes below zero around 5 Jan 2027 \(−₹/)
    ).toBeVisible()
    // The bill's warning names it as an estimate.
    expect(
      within(card).getByText(
        'Shopping card bill (estimated, ₹42,000.00, due 5 Jan 2027) leaves −₹37,000.00 in Salary account — move money before then.'
      )
    ).toBeVisible()
    // Everyday spending is its own, visible line.
    expect(
      within(card).getByText(/Everyday spending of about ₹2,000.00 a day is included/)
    ).toBeVisible()

    const upcoming = within(card).getByRole('list', { name: 'Upcoming' })
    const rows = within(upcoming).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]!).getByText('TEST RENT')).toBeVisible()
    expect(within(rows[0]!).getByText('−₹25,000.00')).toBeVisible()
    expect(within(rows[0]!).getByText('5 Dec 2026')).toBeVisible()
    expect(within(rows[1]!).getByText('Shopping card bill (estimated)')).toBeVisible()
    expect(within(rows[1]!).getByText('−₹37,000.00')).toBeVisible()
  })

  it('everyday_toggle_changes_series', async () => {
    mockPlanning()
    const user = userEvent.setup()
    const router = renderAppAt('/tenants/acme/finance/planning')
    const card = await screen.findByRole('region', { name: 'Salary account forecast' })
    const toggle = screen.getByRole('switch', { name: 'Everyday spending' })
    expect(toggle).toBeChecked()
    const summary = within(card).getByLabelText('Salary account summary')
    // The lowest point is the end of the 90 days.
    expect(within(summary).getAllByText('−₹1,27,000.00')).toHaveLength(2)

    await user.click(toggle)

    expect(toggle).not.toBeChecked()
    expect(router.state.location.search).toMatchObject({ everyday: 0 })
    expect(within(summary).queryByText('−₹1,27,000.00')).toBeNull()
    expect(within(summary).getAllByText('₹53,000.00')).toHaveLength(2)
    expect(within(card).getByText(/Everyday spending is not included/)).toBeVisible()
    // Its balance after the bill is the series without it, too.
    const upcoming = within(card).getByRole('list', { name: 'Upcoming' })
    const bill = within(upcoming).getByText('Shopping card bill (estimated)').closest('li')!
    expect(within(bill).getByText('₹53,000.00')).toBeVisible()
    // The warnings follow the series shown: without everyday spending nothing goes below zero.
    expect(within(card).queryByText(/leaves/)).toBeNull()
    expect(within(card).queryByText(/goes below zero/)).toBeNull()
  })

  it('warns of going below zero before a bill, next to the bill warning', async () => {
    mockPlanning({ forecast: { ...FINANCE_FORECAST, accounts: [salaryForecast(400000)] } })
    renderAppAt('/tenants/acme/finance/planning')

    const card = await screen.findByRole('region', { name: 'Salary account forecast' })
    expect(
      within(card).getByText(/Salary account goes below zero around 14 Dec 2026 \(−₹/)
    ).toBeVisible()
    expect(
      within(card).getByText(/Shopping card bill \(estimated, ₹42,000.00, due 5 Jan 2027\) leaves/)
    ).toBeVisible()
  })

  it('everyday=0 in the URL starts with it off, and anything else means on', async () => {
    mockPlanning()
    renderAppAt('/tenants/acme/finance/planning?everyday=0')
    expect(await screen.findByRole('switch', { name: 'Everyday spending' })).not.toBeChecked()
  })

  it('a bad everyday value means on', async () => {
    mockPlanning()
    renderAppAt('/tenants/acme/finance/planning?everyday=maybe')
    expect(await screen.findByRole('switch', { name: 'Everyday spending' })).toBeChecked()
  })

  it('confirm_and_dismiss_suggestion', async () => {
    const seen = mockPlanning()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    const suggested = await screen.findByRole('list', { name: 'Suggested items' })
    expect(within(suggested).getByText('FAKESHOP GYM')).toBeVisible()
    expect(within(suggested).getByText(/₹1,500.00/)).toBeVisible()
    expect(within(suggested).getByText(/monthly, 3rd/)).toBeVisible()
    // A suggestion is no plan: the confirmed list does not hold it.
    const confirmed = screen.getByRole('list', { name: 'Confirmed items' })
    expect(within(confirmed).queryByText('FAKESHOP GYM')).toBeNull()
    expect(within(confirmed).getByText('TEST RENT')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Confirm FAKESHOP GYM' }))
    await waitFor(() =>
      expect(seen.patches).toEqual([{ id: GYM.id, body: { status: 'confirmed' } }])
    )
    await user.click(screen.getByRole('button', { name: 'Dismiss FAKESHOP GYM' }))
    await waitFor(() =>
      expect(seen.patches.at(-1)).toEqual({ id: GYM.id, body: { status: 'dismissed' } })
    )
    // Both refetch the forecast and the items.
    await waitFor(() => expect(seen.forecastCalls.length).toBeGreaterThan(1))
  })

  it('add_item_sheet_posts_schedule', async () => {
    const seen = mockPlanning()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Add expected item' }))
    await user.type(await screen.findByLabelText('Name'), 'TEST WATER')
    // No account yet: the first of last month, so nothing since the last statement is skipped.
    expect(screen.getByLabelText('Starts')).toHaveValue('2026-10-01')
    await user.click(screen.getByRole('combobox', { name: 'Account' }))
    await user.click(await screen.findByRole('option', { name: 'Salary account ··1234' }))
    // The account's forecast starts on its last statement: so does the item.
    expect(screen.getByLabelText('Starts')).toHaveValue('2026-11-20')
    await user.type(screen.getByLabelText('Amount (₹)'), '1,500.50')
    await user.click(screen.getByRole('combobox', { name: 'Repeats' }))
    await user.click(await screen.findByRole('option', { name: 'Every few months' }))
    await user.type(screen.getByLabelText('Every how many months'), '3')
    await user.type(screen.getByLabelText('Day of the month'), '10')
    const start = screen.getByLabelText('First month (any day in it)')
    await user.clear(start)
    await user.type(start, '2026-12-01')
    await user.click(screen.getByRole('button', { name: 'Add expected item', hidden: false }))

    await waitFor(() =>
      expect(seen.posts).toEqual([
        {
          accountId: ACCOUNT_SAVINGS_ID,
          name: 'TEST WATER',
          direction: 'outflow',
          amountMinor: 150050,
          schedule: { kind: 'every_n_months', n: 3, day: 10 },
          startsOn: '2026-12-01',
          endsOn: null,
        },
      ])
    )
  })

  it('keeps a start the person typed when the account changes', async () => {
    mockPlanning()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Add expected item' }))
    const start = await screen.findByLabelText('Starts')
    await user.clear(start)
    await user.type(start, '2027-02-01')
    await user.click(screen.getByRole('combobox', { name: 'Account' }))
    await user.click(await screen.findByRole('option', { name: 'Salary account ··1234' }))

    expect(screen.getByLabelText('Starts')).toHaveValue('2027-02-01')
  })

  it('a one-off item posts its day as the start too', async () => {
    const seen = mockPlanning()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Add expected item' }))
    await user.type(await screen.findByLabelText('Name'), 'TEST BONUS')
    await user.click(screen.getByRole('combobox', { name: 'Account' }))
    await user.click(await screen.findByRole('option', { name: 'Salary account ··1234' }))
    await user.click(screen.getByRole('combobox', { name: 'Money' }))
    await user.click(await screen.findByRole('option', { name: 'Coming in' }))
    await user.type(screen.getByLabelText('Amount (₹)'), '20000')
    await user.click(screen.getByRole('combobox', { name: 'Repeats' }))
    await user.click(await screen.findByRole('option', { name: 'Once' }))
    await user.type(screen.getByLabelText('On'), '2027-01-15')
    await user.click(screen.getByRole('button', { name: 'Add expected item', hidden: false }))

    await waitFor(() =>
      expect(seen.posts).toEqual([
        {
          accountId: ACCOUNT_SAVINGS_ID,
          name: 'TEST BONUS',
          direction: 'inflow',
          amountMinor: 2000000,
          schedule: { kind: 'once', on: '2027-01-15' },
          startsOn: '2027-01-15',
          endsOn: null,
        },
      ])
    )
  })

  it('asks for the missing fields instead of posting', async () => {
    const seen = mockPlanning()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Add expected item' }))
    await user.click(
      await screen.findByRole('button', { name: 'Add expected item', hidden: false })
    )
    expect(await screen.findByText('Name is required.')).toBeVisible()
    expect(screen.getByText('Choose an account.')).toBeVisible()
    expect(seen.posts).toEqual([])
  })

  it('edits a confirmed item without touching its category or merchant, and deletes on a second click', async () => {
    const seen = mockPlanning()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Edit TEST RENT' }))
    const amount = await screen.findByLabelText('Amount (₹)')
    expect(amount).toHaveValue('25000')
    await user.clear(amount)
    await user.type(amount, '26000')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() =>
      expect(seen.patches).toEqual([
        {
          id: RENT.id,
          body: {
            accountId: ACCOUNT_SAVINGS_ID,
            name: 'TEST RENT',
            direction: 'outflow',
            amountMinor: 2600000,
            schedule: { kind: 'monthly', day: 5 },
            startsOn: '2026-01-01',
            endsOn: null,
          },
        },
      ])
    )

    await user.click(await screen.findByRole('button', { name: 'Delete TEST RENT' }))
    expect(seen.deletes).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Confirm delete TEST RENT' }))
    await waitFor(() => expect(seen.deletes).toEqual([RENT.id]))
  })

  it('find_recurring_reports_how_many_it_suggested', async () => {
    const seen = mockPlanning({ suggestedByDetect: 2 })
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Find recurring' }))
    await waitFor(() => expect(seen.detects).toBe(1))
    expect(
      await screen.findByText('Found 2 new suggestions. Confirm the ones that are right.')
    ).toBeVisible()
  })

  it('viewer_read_only', async () => {
    mockPlanning({ role: 'viewer' })
    renderAppAt('/tenants/acme/finance/planning')

    await screen.findByRole('region', { name: 'Salary account forecast' })
    await screen.findByText('FAKESHOP GYM')
    expect(
      screen.getByText('Viewers can look at the forecast but not change it.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Find recurring' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add expected item' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^(Confirm|Dismiss|Edit|Delete) / })).toBeNull()
  })

  it('unlinked_cards_note', async () => {
    mockPlanning({
      forecast: {
        ...FINANCE_FORECAST,
        unlinkedCards: [
          { accountId: 'c1', name: 'Spare card', reason: 'no_paying_account' },
          { accountId: 'c2', name: 'Other card', reason: 'paying_account_not_savings' },
        ],
      },
    })
    renderAppAt('/tenants/acme/finance/planning')

    const note = await screen.findByText(/Card bills are missing from the forecast for/)
    expect(note).toHaveTextContent(
      'Card bills are missing from the forecast for Spare card (no paying account) and Other card (its paying account is not a savings account). Link them in Accounts.'
    )
    expect(within(note).getByRole('link', { name: 'Accounts' })).toHaveAttribute(
      'href',
      '/tenants/acme/finance/accounts'
    )
  })

  it('names a linked card with no bill to forecast, and where to fix it', async () => {
    mockPlanning({
      forecast: {
        ...FINANCE_FORECAST,
        unlinkedCards: [{ accountId: 'c3', name: 'New card', reason: 'no_bill_data' }],
      },
    })
    renderAppAt('/tenants/acme/finance/planning')

    const note = await screen.findByText(/New card has no statement/)
    expect(note).toHaveTextContent(
      'Card bills are missing from the forecast for New card: New card has no statement with a due date and a total due yet. Upload one in Statements.'
    )
    expect(within(note).getByRole('link', { name: 'Statements' })).toHaveAttribute(
      'href',
      '/tenants/acme/finance/statements'
    )
    expect(screen.queryByText(/Link them in/)).toBeNull()
  })

  it('warns from today: a dip before today is a past note, not a call to move money', async () => {
    // No everyday spending, so it stays above zero from today on; below zero on 25 Nov only.
    const account = salaryForecast(0)
    const days = account.days.map((day) =>
      day.on === '2026-11-25' ? { ...day, balanceMinor: -50000 } : day
    )
    mockPlanning({
      forecast: { ...FINANCE_FORECAST, accounts: [{ ...account, days, warnings: [] }] },
    })
    renderAppAt('/tenants/acme/finance/planning')

    const card = await screen.findByRole('region', { name: 'Salary account forecast' })
    expect(
      within(card).getByText(
        'Salary account was likely below zero around 25 Nov 2026 (−₹500.00) — not yet in any statement.'
      )
    ).toBeVisible()
    expect(within(card).queryByText(/move money/)).toBeNull()
  })

  it('says when everyday spending rests on fewer than three months', async () => {
    mockPlanning({
      forecast: { ...FINANCE_FORECAST, accounts: [{ ...salaryForecast(), everydayMonths: 1 }] },
    })
    renderAppAt('/tenants/acme/finance/planning')

    const card = await screen.findByRole('region', { name: 'Salary account forecast' })
    expect(within(card).getByText(/based on 1 month of statements/)).toBeVisible()
  })

  it('names an account with no balance yet instead of forecasting it', async () => {
    mockPlanning({
      forecast: {
        ...FINANCE_FORECAST,
        stale: [{ accountId: 's1', name: 'Joint account', startOn: null }],
      },
    })
    renderAppAt('/tenants/acme/finance/planning')

    expect(
      await screen.findByText(/Joint account has no statement yet, so there is no forecast for it/)
    ).toBeVisible()
  })

  it('says so when there is nothing to forecast', async () => {
    mockPlanning({ forecast: { ...FINANCE_FORECAST, accounts: [], unlinkedCards: [] } })
    renderAppAt('/tenants/acme/finance/planning')

    expect(await screen.findByText(/No savings account has a statement yet/)).toBeVisible()
  })

  it('delete_confirmation_lapses: blur, a failed delete and five seconds each reset it', async () => {
    const seen = mockPlanning()
    server.use(
      http.delete(`${FINANCE}/expected-items/:id`, () =>
        HttpResponse.json({ success: false, message: 'No.', statusCode: 500 }, { status: 500 })
      )
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Delete TEST RENT' }))
    expect(screen.getByRole('button', { name: 'Confirm delete TEST RENT' })).toBeVisible()
    // Moving on resets it.
    await user.tab()
    expect(await screen.findByRole('button', { name: 'Delete TEST RENT' })).toBeVisible()

    // A failed delete resets it.
    await user.click(screen.getByRole('button', { name: 'Delete TEST RENT' }))
    await user.click(screen.getByRole('button', { name: 'Confirm delete TEST RENT' }))
    expect(await screen.findByRole('button', { name: 'Delete TEST RENT' })).toBeVisible()
    expect(seen.deletes).toEqual([])

    // Left alone, it lapses.
    await user.click(screen.getByRole('button', { name: 'Delete TEST RENT' }))
    expect(screen.getByRole('button', { name: 'Confirm delete TEST RENT' })).toBeVisible()
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Delete TEST RENT' })).toBeVisible(),
      { timeout: 7000 }
    )
  }, 20_000)

  it('shows a server error on the schedule in the form', async () => {
    mockPlanning()
    server.use(
      http.post(`${FINANCE}/expected-items`, () =>
        HttpResponse.json(
          {
            success: false,
            message: 'Invalid.',
            statusCode: 400,
            errors: { schedule: ['A one-off date must fall within the start and end dates.'] },
          },
          { status: 400 }
        )
      )
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/planning')

    await user.click(await screen.findByRole('button', { name: 'Add expected item' }))
    await user.type(await screen.findByLabelText('Name'), 'TEST WATER')
    await user.click(screen.getByRole('combobox', { name: 'Account' }))
    await user.click(await screen.findByRole('option', { name: 'Salary account ··1234' }))
    await user.type(screen.getByLabelText('Amount (₹)'), '100')
    await user.type(screen.getByLabelText('Day of the month'), '5')
    await user.click(screen.getByRole('button', { name: 'Add expected item', hidden: false }))

    expect(
      await screen.findByText('A one-off date must fall within the start and end dates.')
    ).toBeVisible()
  })
})
