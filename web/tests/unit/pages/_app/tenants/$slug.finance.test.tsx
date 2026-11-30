import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { MembershipRole } from '@/constants/roles'
import { resetSessionForTests } from '@/http/session'
import { toast } from '@/lib/toast'
import { queryClient, ROUTER_DEFAULTS } from '@/router'
import { routeTree } from '@/routeTree.gen'
import { useAuthStore } from '@/states/auth.store'
import {
  ACCOUNT_CARD_ID,
  ACCOUNT_SAVINGS_ID,
  FINANCE_ACCOUNTS,
  FINANCE_MEMBERS,
  STATEMENT_IDS,
  testStatement,
} from '@/tests/fixtures/finance'
import { TENANT_ID } from '@/tests/fixtures/ids'
import { listPage } from '@/tests/fixtures/list-page'
import { fail, ok, tenantDetail, testUser } from '@/tests/mocks/handlers'
import { server } from '@/tests/mocks/server'
import type { FinanceAccount, FinanceStatement } from '@/types/finance.types'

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

/** The base path of the finance API for the acme household. */
const FINANCE = '/api/v1/tenants/acme/finance'

/** Serves the household to a member of `role`, with its people, accounts and statements. */
function mockHousehold({
  role = 'owner',
  accounts = FINANCE_ACCOUNTS,
  statements = [],
}: {
  role?: MembershipRole
  accounts?: FinanceAccount[]
  statements?: FinanceStatement[]
} = {}) {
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
    http.get(`${FINANCE}/accounts`, () => ok(accounts, 'Accounts.')),
    http.get(`${FINANCE}/statements`, () => ok(listPage(statements), 'Statements.'))
  )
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

/** A PDF file, named `name`. */
function pdf(name: string): File {
  return new File(['%PDF-1.7 test'], name, { type: 'application/pdf' })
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

describe('the household Accounts page', () => {
  it('lists each account with its mask, owner and password badge', async () => {
    mockHousehold()
    renderAppAt('/tenants/acme/finance/accounts')

    const salary = await screen.findByRole('listitem', { name: /Salary account/ })
    expect(within(salary).getByText('HDFC Bank · Savings account')).toBeInTheDocument()
    expect(within(salary).getByText('••••1234')).toBeInTheDocument()
    expect(within(salary).getByText('Ada Lovelace')).toBeInTheDocument()
    expect(within(salary).getByText('Password saved')).toBeInTheDocument()

    const card = screen.getByRole('listitem', { name: /Regalia/ })
    expect(within(card).getByText('Joint')).toBeInTheDocument()
    expect(within(card).getByText('Pays bills from Salary account ••••1234')).toBeInTheDocument()
    expect(within(card).queryByText('Password saved')).toBeNull()
    await waitFor(() => expect(document.title).toBe('Accounts · Acme Corp · Household Finance'))
  })

  it('password field never renders a stored value', async () => {
    mockHousehold()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/accounts')

    const salary = await screen.findByRole('listitem', { name: /Salary account/ })
    await user.click(within(salary).getByRole('button', { name: 'Statement password' }))

    const field = await screen.findByLabelText('Statement password', { selector: 'input' })
    expect(field).toHaveAttribute('type', 'password')
    expect(field).toHaveValue('')
    expect(within(salary).getByText('Saved')).toBeInTheDocument()
    expect(within(salary).getByRole('button', { name: 'Remove password' })).toBeInTheDocument()
  })

  it('saves a typed password with PUT, clears the field, and never echoes it', async () => {
    mockHousehold()
    let sent: unknown
    server.use(
      http.put(`${FINANCE}/accounts/${ACCOUNT_CARD_ID}/password`, async ({ request }) => {
        sent = await request.json()
        return ok({ ...FINANCE_ACCOUNTS[1], hasPassword: true }, 'Statement password saved.')
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/accounts')

    const card = await screen.findByRole('listitem', { name: /Regalia/ })
    await user.click(within(card).getByRole('button', { name: 'Statement password' }))
    const field = await screen.findByLabelText('Statement password', { selector: 'input' })
    await user.type(field, ' s3cret ')
    await user.click(within(card).getByRole('button', { name: 'Save password' }))

    await waitFor(() => expect(sent).toEqual({ password: ' s3cret ' }))
    expect(screen.queryByDisplayValue(/s3cret/)).toBeNull()
  })

  it('opens the password form of the account named in the link', async () => {
    mockHousehold()
    renderAppAt(`/tenants/acme/finance/accounts?passwordFor=${ACCOUNT_CARD_ID}`)
    const field = await screen.findByLabelText('Statement password', { selector: 'input' })
    expect(field.closest('[role="listitem"]')).toHaveAccessibleName(/Regalia/)
  })

  it('creates an account, deriving the statement format, and shows the duplicate refusal', async () => {
    mockHousehold()
    let body: unknown
    server.use(
      http.post(`${FINANCE}/accounts`, async ({ request }) => {
        body = await request.json()
        return fail(
          'Your household already has this account. Edit the existing one instead.',
          409,
          'ACCOUNT_EXISTS'
        )
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/accounts')

    await user.click(await screen.findByRole('button', { name: 'Add an account' }))
    await user.type(await screen.findByLabelText('Name'), 'Joint savings')
    await user.type(screen.getByLabelText('Last 4 digits'), '4321')
    await user.click(screen.getByRole('button', { name: 'Save account' }))

    await waitFor(() =>
      expect(body).toEqual({
        institution: 'hdfc',
        kind: 'savings',
        statementFormat: 'hdfc_savings',
        name: 'Joint savings',
        numberMask: '4321',
        ownerMemberId: null,
        paysFromAccountId: null,
      })
    )
    expect(
      await screen.findByText(
        'Your household already has this account. Edit the existing one instead.'
      )
    ).toBeInTheDocument()
  })

  it('edits only the changed fields of an account', async () => {
    mockHousehold()
    let body: unknown
    server.use(
      http.patch(`${FINANCE}/accounts/${ACCOUNT_SAVINGS_ID}`, async ({ request }) => {
        body = await request.json()
        return ok({ ...FINANCE_ACCOUNTS[0], name: 'Pay account' }, 'Account saved.')
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/accounts')

    const salary = await screen.findByRole('listitem', { name: /Salary account/ })
    await user.click(within(salary).getByRole('button', { name: 'Edit' }))
    const name = await screen.findByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Pay account')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(body).toEqual({ name: 'Pay account' }))
  })

  it('saves the names on statements as upper-case, one per line', async () => {
    mockHousehold()
    let body: unknown
    server.use(
      http.patch(`${FINANCE}/members/${FINANCE_MEMBERS[1]?.id}`, async ({ request }) => {
        body = await request.json()
        return ok(FINANCE_MEMBERS[1], 'Person saved.')
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/accounts')

    const cleo = await screen.findByRole('group', { name: 'Cleo Dane' })
    await user.type(
      within(cleo).getByLabelText('Names on statements'),
      'mrs  cleo dane\nC DANE\nMRS CLEO DANE'
    )
    await user.click(within(cleo).getByRole('button', { name: 'Save names' }))

    await waitFor(() => expect(body).toEqual({ statementNames: ['MRS CLEO DANE', 'C DANE'] }))
  })

  it('is read-only for a viewer', async () => {
    mockHousehold({ role: 'viewer' })
    renderAppAt('/tenants/acme/finance/accounts')

    await screen.findByRole('listitem', { name: /Salary account/ })
    expect(
      screen.getByText('Viewers can look at accounts but not change them.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add an account' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Statement password' })).toBeNull()
    expect(screen.queryByLabelText('Names on statements')).toBeNull()
  })
})

describe('the AI categorisation disclosure', () => {
  it.each([
    [true, 'AI categorisation is on.'],
    [false, 'AI categorisation is off.'],
  ])('says what is sent and whether it is on (%s)', async (enabled, status) => {
    mockHousehold()
    server.use(
      http.get(`${FINANCE}/settings`, () =>
        ok({ aiCategorisationEnabled: enabled }, 'Finance settings.')
      )
    )
    renderAppAt('/tenants/acme/finance/accounts')

    const card = await screen.findByRole('region', { name: 'AI categorisation' })
    expect(await within(card).findByText(status)).toBeInTheDocument()
    expect(card).toHaveTextContent(
      /only merchant names and your category names are sent to Anthropic’s API/
    )
    expect(card).toHaveTextContent(/Amounts, dates and account details are never sent/)
    expect(card).toHaveTextContent(/neither are lines that look like a payment to a person/)
  })
})

describe('the household Statements page', () => {
  it('upload sends application/pdf per file, one after the other', async () => {
    mockHousehold()
    const seen: Array<{ type: string | null; account: string; size: number }> = []
    server.use(
      http.post(`${FINANCE}/accounts/:accountId/statements`, async ({ request, params }) => {
        seen.push({
          type: request.headers.get('content-type'),
          account: String(params.accountId),
          size: (await request.arrayBuffer()).byteLength,
        })
        return ok(
          { ...testStatement(STATEMENT_IDS.uploaded, { status: 'queued' }), duplicate: false },
          'Statement uploaded. We are reading it now.',
          201
        )
      })
    )
    const success = vi.spyOn(toast, 'success')
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/statements')

    const input = await screen.findByLabelText('Statement PDFs')
    expect(input).toHaveAttribute('accept', 'application/pdf')
    expect(input).toHaveAttribute('multiple')
    await user.upload(input, [pdf('oct.pdf'), pdf('nov.pdf')])

    await waitFor(() => expect(seen).toHaveLength(2))
    expect(seen.map((request) => request.type)).toEqual(['application/pdf', 'application/pdf'])
    expect(seen[0]?.account).toBe(ACCOUNT_SAVINGS_ID)
    expect(seen[0]?.size).toBe('%PDF-1.7 test'.length)
    await waitFor(() => expect(success).toHaveBeenCalledTimes(2))
  })

  it('duplicate response shows Already imported', async () => {
    mockHousehold()
    server.use(
      http.post(`${FINANCE}/accounts/:accountId/statements`, () =>
        ok({ ...testStatement(STATEMENT_IDS.imported), duplicate: true }, 'Already imported', 200)
      )
    )
    const warning = vi.spyOn(toast, 'warning')
    const success = vi.spyOn(toast, 'success')
    success.mockClear()
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/statements')

    await user.upload(await screen.findByLabelText('Statement PDFs'), pdf('oct.pdf'))

    await waitFor(() =>
      expect(warning).toHaveBeenCalledWith('Already imported', { description: 'oct.pdf' })
    )
    expect(success).not.toHaveBeenCalled()
  })

  it('ignores a drop while a batch is uploading', async () => {
    mockHousehold()
    let posts = 0
    /** Lets the held upload answer. */
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.post(`${FINANCE}/accounts/:accountId/statements`, async () => {
        posts += 1
        await gate
        return ok({ ...testStatement(STATEMENT_IDS.uploaded), duplicate: false }, 'Uploaded.', 201)
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/statements')

    await user.upload(await screen.findByLabelText('Statement PDFs'), pdf('a.pdf'))
    await screen.findByText(/Uploading a\.pdf/)
    const area = screen.getByLabelText('Statement PDFs').parentElement!
    fireEvent.drop(area, { dataTransfer: { files: [pdf('b.pdf')] } })
    release()

    await waitFor(() => expect(screen.queryByText(/Uploading/)).toBeNull())
    expect(posts).toBe(1)
  })

  it('refuses a file that is not a PDF without sending it', async () => {
    mockHousehold()
    let posts = 0
    server.use(
      http.post(`${FINANCE}/accounts/:accountId/statements`, () => {
        posts += 1
        return fail('No', 400)
      })
    )
    const user = userEvent.setup({ applyAccept: false })
    renderAppAt('/tenants/acme/finance/statements')

    await user.upload(
      await screen.findByLabelText('Statement PDFs'),
      new File(['x'], 'notes.txt', { type: 'text/plain' })
    )

    expect(
      await screen.findByText('notes.txt: Only PDF files can be uploaded.')
    ).toBeInTheDocument()
    expect(posts).toBe(0)
  })

  it('xlsx_accepted_only_for_broker', async () => {
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    /** An `.xlsx` file of the spreadsheet type. */
    const xlsx = (name: string) => new File(['x'], name, { type: XLSX })
    const broker: FinanceAccount = {
      ...FINANCE_ACCOUNTS[0]!,
      id: '81000000-0000-4000-8000-0000000000b1',
      institution: 'zerodha',
      kind: 'broker',
      statementFormat: 'zerodha_holdings',
      name: 'Zerodha',
      numberMask: '1234',
    }
    const types: string[] = []
    server.use(
      http.post(`${FINANCE}/accounts/:accountId/statements`, ({ request }) => {
        types.push(request.headers.get('content-type') ?? '')
        return ok({ ...testStatement(STATEMENT_IDS.uploaded), duplicate: false }, 'Uploaded.', 201)
      })
    )
    const user = userEvent.setup({ applyAccept: false })

    mockHousehold()
    renderAppAt('/tenants/acme/finance/statements')
    await user.upload(await screen.findByLabelText('Statement PDFs'), xlsx('holdings.xlsx'))
    expect(
      await screen.findByText('holdings.xlsx: Only PDF files can be uploaded.')
    ).toBeInTheDocument()
    expect(types).toEqual([])
    cleanup()
    queryClient.clear()

    mockHousehold({ accounts: [broker] })
    renderAppAt('/tenants/acme/finance/statements')
    expect(
      await screen.findByText('Zerodha Console → Portfolio → Holdings → Download (XLSX)')
    ).toBeInTheDocument()
    await user.upload(await screen.findByLabelText('Holdings export'), pdf('a.pdf'))
    expect(
      await screen.findByText(
        'a.pdf: This account takes Zerodha holdings exports (.xlsx), not PDF statements.'
      )
    ).toBeInTheDocument()
    expect(types).toEqual([])
    await user.upload(screen.getByLabelText('Holdings export'), xlsx('holdings.xlsx'))
    await waitFor(() => expect(types).toEqual([XLSX]))
    await user.upload(
      screen.getByLabelText('Holdings export'),
      new File(['x'], 'again.xlsx', { type: 'application/octet-stream' })
    )
    await waitFor(() => expect(types).toEqual([XLSX, XLSX]))
  })

  it('a broker account without the holdings format takes PDFs, as the API decides', async () => {
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    const broker: FinanceAccount = {
      ...FINANCE_ACCOUNTS[0]!,
      id: '81000000-0000-4000-8000-0000000000b2',
      institution: 'other',
      kind: 'broker',
      statementFormat: null,
      name: 'Other broker',
      numberMask: '1234',
    }
    const types: string[] = []
    server.use(
      http.post(`${FINANCE}/accounts/:accountId/statements`, ({ request }) => {
        types.push(request.headers.get('content-type') ?? '')
        return ok({ ...testStatement(STATEMENT_IDS.uploaded), duplicate: false }, 'Uploaded.', 201)
      })
    )
    const user = userEvent.setup({ applyAccept: false })

    mockHousehold({ accounts: [broker] })
    renderAppAt('/tenants/acme/finance/statements')
    const input = await screen.findByLabelText('Statement PDFs')
    await user.upload(input, new File(['x'], 'holdings.xlsx', { type: XLSX }))
    expect(
      await screen.findByText('holdings.xlsx: Only PDF files can be uploaded.')
    ).toBeInTheDocument()
    expect(types).toEqual([])
    await user.upload(input, pdf('a.pdf'))
    await waitFor(() => expect(types).toEqual(['application/pdf']))
  })

  it('marks a superseded holdings snapshot', async () => {
    mockHousehold({
      statements: [
        testStatement(STATEMENT_IDS.imported, { superseded: true }),
        testStatement(STATEMENT_IDS.review),
      ],
    })
    renderAppAt('/tenants/acme/finance/statements')

    expect(await screen.findByText('Superseded')).toBeInTheDocument()
    expect(screen.getAllByText('Superseded')).toHaveLength(1)
  })

  it('password_needed row links to the account password form', async () => {
    mockHousehold({
      statements: [
        testStatement(STATEMENT_IDS.password, {
          accountId: ACCOUNT_CARD_ID,
          status: 'password_needed',
          statusDetail: 'This statement is locked. Save its password on the account, then retry.',
        }),
      ],
    })
    const router = renderAppAt('/tenants/acme/finance/statements')
    const user = userEvent.setup()

    expect(await screen.findByText('Password needed')).toBeInTheDocument()
    expect(
      screen.getByText('This statement is locked. Save its password on the account, then retry.')
    ).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Add the statement password' })
    await user.click(link)

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/tenants/acme/finance/accounts')
    )
    expect(router.state.location.search).toMatchObject({ passwordFor: ACCOUNT_CARD_ID })
    expect(
      await screen.findByLabelText('Statement password', { selector: 'input' })
    ).toBeInTheDocument()
  })

  it('retry calls retry endpoint', async () => {
    mockHousehold({
      statements: [
        testStatement(STATEMENT_IDS.failed, {
          status: 'failed',
          statusDetail: 'We could not read this PDF.',
        }),
      ],
    })
    let retried = ''
    server.use(
      http.post(`${FINANCE}/statements/:id/retry`, ({ params }) => {
        retried = String(params.id)
        return ok(
          testStatement(STATEMENT_IDS.failed, { status: 'queued' }),
          'We are reading the statement again.'
        )
      })
    )
    const user = userEvent.setup()
    renderAppAt('/tenants/acme/finance/statements')

    await user.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(retried).toBe(STATEMENT_IDS.failed))
  })

  it('shows each status as a chip, with the check detail for a review', async () => {
    mockHousehold({
      statements: [
        testStatement(STATEMENT_IDS.review, {
          status: 'needs_review',
          statusDetail: 'The closing balance is off by ₹120.',
        }),
        testStatement(STATEMENT_IDS.parsing, {
          status: 'parsing',
          updatedAt: new Date().toISOString(),
        }),
        testStatement(STATEMENT_IDS.imported),
      ],
    })
    renderAppAt('/tenants/acme/finance/statements')

    expect(await screen.findByText('Needs review')).toBeInTheDocument()
    expect(screen.getByText('The closing balance is off by ₹120.')).toBeInTheDocument()
    expect(screen.getByText('Reading')).toBeInTheDocument()
    expect(screen.getByText('Imported')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('offers no upload or retry to a viewer', async () => {
    mockHousehold({
      role: 'viewer',
      statements: [
        testStatement(STATEMENT_IDS.failed, { status: 'failed', statusDetail: 'Could not read.' }),
      ],
    })
    renderAppAt('/tenants/acme/finance/statements')

    await screen.findByText('Could not read.')
    expect(screen.queryByLabelText('Statement PDFs')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(
      screen.getByText('Viewers can look at statements but not upload them.')
    ).toBeInTheDocument()
  })

  it('asks for an account before an upload can start', async () => {
    mockHousehold({ accounts: [] })
    renderAppAt('/tenants/acme/finance/statements')
    expect(
      await screen.findByText('Add an account before you upload a statement.')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add an account' })).toBeInTheDocument()
  })
})
