/**
 * @file The monthly budgets API: an editor writes and any member reads, a
 * non-member gets 404, the progress counts the dashboard's spending (child
 * categories and one person's lines included), refunds net off, and the
 * response says which accounts' statements do not reach the month.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { currentMonth } from '@/services/finance/budget.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const userMembershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * One budget of the GET response.
 */
interface BudgetRow {
  id: string
  categoryId: string
  categoryName: string
  memberId: string | null
  memberName: string | null
  amountMinor: number
  warnPct: number
  spentMinor: number
  remainingMinor: number
  pct: number
  expectedByTodayMinor: number | null
  threeMonthAverageMinor: number
}

/**
 * The GET response's data.
 */
interface Overview {
  month: string
  dataThrough: { accountId: string; name: string; periodEnd: string | null }[]
  uncoveredAccountIds: string[]
  partialAccountIds: string[]
  budgets: BudgetRow[]
}

/**
 * A household with an owner, a second person and one savings account with a statement.
 */
interface Home {
  tenant: Tenant
  token: string
  accountId: string
  statementId: string
  memberA: string
  memberB: string
}

/**
 * A response's data, typed.
 * @param response - The supertest response.
 * @returns The data.
 */
function data<T>(response: Response): T {
  return (response.body as { data: T }).data
}

/**
 * A fresh household with its categories and people seeded.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Budget Home',
    slug: `budget-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  for (const path of ['categories', 'members']) {
    await request(app)
      .get(`/api/v1/tenants/${tenant.slug}/finance/${path}`)
      .set('Authorization', `Bearer ${token}`)
  }
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Joint Savings', '1234') returning id`
  const [statement] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_end)
    values (${tenant.id}, ${account!.id}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', '2099-12-31')
    returning id`
  const [memberA] = await sql<{ id: string }[]>`
    select id from finance_members where tenant_id = ${tenant.id} and user_id = ${owner.id}`
  const [memberB] = await sql<{ id: string }[]>`
    insert into finance_members (tenant_id, display_name) values (${tenant.id}, 'Test Person B') returning id`
  return {
    tenant,
    token,
    accountId: account!.id,
    statementId: statement!.id,
    memberA: memberA!.id,
    memberB: memberB!.id,
  }
}

/**
 * The finance path for a tenant.
 * @param h - The household.
 * @param rest - What follows `/finance`.
 * @returns The full path.
 */
function path(h: Home, rest: string): string {
  return `/api/v1/tenants/${h.tenant.slug}/finance${rest}`
}

/**
 * A seeded category's id.
 * @param h - The household.
 * @param name - The category's name.
 * @returns The id.
 */
async function categoryId(h: Home, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    select id from finance_categories where tenant_id = ${h.tenant.id} and name = ${name}`
  return row!.id
}

/**
 * Add one synthetic line the person categorised.
 * @param h - The household.
 * @param categoryOf - The category's id.
 * @param amountMinor - The amount in paise.
 * @param postedOn - The day.
 * @param options - The person, direction and flags.
 * @param options.memberId - The person the line belongs to.
 * @param options.direction - `debit` by default.
 * @param options.flags - Flags, such as `refund`.
 */
async function addLine(
  h: Home,
  categoryOf: string,
  amountMinor: number,
  postedOn: string,
  options: { memberId?: string | null; direction?: 'debit' | 'credit'; flags?: string[] } = {}
): Promise<void> {
  await sql`
    insert into finance_transactions (tenant_id, account_id, statement_id, member_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags, category_id, category_source)
    values (${h.tenant.id}, ${h.accountId}, ${h.statementId}, ${options.memberId ?? null}, ${postedOn}, 'FAKESHOP', 'FAKESHOP',
            ${amountMinor}, ${options.direction ?? 'debit'}, ${randomUUID().replaceAll('-', '').repeat(2)},
            ${options.flags ?? []}::text[], ${categoryOf}, 'user')`
}

/**
 * Create a budget through the API.
 * @param h - The household.
 * @param body - The body.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function createBudget(h: Home, body: Record<string, unknown>, token = h.token) {
  return request(app).post(path(h, '/budgets')).set('Authorization', `Bearer ${token}`).send(body)
}

/**
 * Read the budgets of a month.
 * @param h - The household.
 * @param month - `YYYY-MM`; omitted for the default.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function listBudgets(h: Home, month?: string, token = h.token) {
  return request(app)
    .get(path(h, month ? `/budgets?month=${month}` : '/budgets'))
    .set('Authorization', `Bearer ${token}`)
}

/**
 * Read the three-month average a new budget would start from.
 * @param h - The household.
 * @param query - The query string.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function averageOf(h: Home, query: string, token = h.token) {
  return request(app)
    .get(path(h, `/budgets/average?${query}`))
    .set('Authorization', `Bearer ${token}`)
}

describe('finance budgets', () => {
  it('creates_lists_updates_deletes', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')

    const created = await createBudget(h, { categoryId: groceries, amountMinor: 1_000_000 })
    const id = data<{ id: string; warnPct: number }>(created).id
    const patched = await request(app)
      .patch(path(h, `/budgets/${id}`))
      .set('Authorization', `Bearer ${h.token}`)
      .send({ amountMinor: 2_000_000, warnPct: 90 })
    const listed = await listBudgets(h, '2026-03')
    const removed = await request(app)
      .delete(path(h, `/budgets/${id}`))
      .set('Authorization', `Bearer ${h.token}`)
    const after = await listBudgets(h, '2026-03')
    const gone = await request(app)
      .delete(path(h, `/budgets/${id}`))
      .set('Authorization', `Bearer ${h.token}`)

    expect(created.status).toBe(201)
    expect(data<{ warnPct: number }>(created).warnPct).toBe(80)
    expect(patched.status).toBe(200)
    expect(data<Overview>(listed).budgets).toEqual([
      expect.objectContaining({
        id,
        categoryName: 'Groceries',
        memberId: null,
        memberName: null,
        amountMinor: 2_000_000,
        warnPct: 90,
        spentMinor: 0,
        remainingMinor: 2_000_000,
        pct: 0,
        expectedByTodayMinor: null,
        threeMonthAverageMinor: 0,
      }),
    ])
    expect(removed.status).toBe(204)
    expect(data<Overview>(after).budgets).toEqual([])
    expect(gone.status).toBe(404)
  })

  it('editor_only_writes', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: h.tenant.id,
      role: 'viewer',
    })
    const viewerToken = strongSessionToken(viewer)
    const created = await createBudget(h, { categoryId: groceries, amountMinor: 500_000 })
    const id = data<{ id: string }>(created).id

    const read = await listBudgets(h, '2026-03', viewerToken)
    const refusedCreate = await createBudget(
      h,
      { categoryId: await categoryId(h, 'Shopping'), amountMinor: 1 },
      viewerToken
    )
    const refusedPatch = await request(app)
      .patch(path(h, `/budgets/${id}`))
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ amountMinor: 1 })
    const refusedDelete = await request(app)
      .delete(path(h, `/budgets/${id}`))
      .set('Authorization', `Bearer ${viewerToken}`)

    expect(read.status).toBe(200)
    expect(data<Overview>(read).budgets).toHaveLength(1)
    expect(refusedCreate.status).toBe(403)
    expect(refusedPatch.status).toBe(403)
    expect(refusedDelete.status).toBe(403)
  })

  it('rejects_income_category', async () => {
    const h = await home()
    const [income] = await sql<{ id: string }[]>`
      select id from finance_categories where tenant_id = ${h.tenant.id} and kind = 'income' limit 1`

    const response = await createBudget(h, { categoryId: income!.id, amountMinor: 100_000 })
    const foreign = await createBudget(h, { categoryId: randomUUID(), amountMinor: 100_000 })
    const badMember = await createBudget(h, {
      categoryId: await categoryId(h, 'Groceries'),
      memberId: randomUUID(),
      amountMinor: 100_000,
    })

    expect(response.status).toBe(400)
    expect((response.body as { errors: Record<string, string[]> }).errors.categoryId).toHaveLength(
      1
    )
    expect(foreign.status).toBe(400)
    expect(badMember.status).toBe(400)
    expect((badMember.body as { errors: Record<string, string[]> }).errors.memberId).toHaveLength(1)
  })

  it('duplicate_is_409', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    await createBudget(h, { categoryId: groceries, amountMinor: 100_000 })

    const again = await createBudget(h, { categoryId: groceries, amountMinor: 200_000 })
    const person = await createBudget(h, {
      categoryId: groceries,
      memberId: h.memberA,
      amountMinor: 200_000,
    })
    const personAgain = await createBudget(h, {
      categoryId: groceries,
      memberId: h.memberA,
      amountMinor: 300_000,
    })

    expect(again.status).toBe(409)
    expect((again.body as { code: string }).code).toBe('BUDGET_EXISTS')
    expect(person.status).toBe(201)
    expect(personAgain.status).toBe(409)
  })

  it('progress_counts_children_and_person', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    const child = await request(app)
      .post(path(h, '/categories'))
      .set('Authorization', `Bearer ${h.token}`)
      .send({ name: 'Fresh produce', kind: 'spend', parentId: groceries })
    const childId = data<{ id: string }>(child).id
    await addLine(h, groceries, 100_000, '2026-03-05', { memberId: h.memberA })
    await addLine(h, childId, 50_000, '2026-03-06', { memberId: h.memberB })
    await addLine(h, childId, 25_000, '2026-04-01', { memberId: h.memberA })
    await createBudget(h, { categoryId: groceries, amountMinor: 1_000_000 })
    await createBudget(h, { categoryId: groceries, memberId: h.memberA, amountMinor: 1_000_000 })

    const response = await listBudgets(h, '2026-03')
    const summary = await request(app)
      .get(path(h, '/summary?from=2026-03-01&to=2026-03-31'))
      .set('Authorization', `Bearer ${h.token}`)

    const budgets = data<Overview>(response).budgets
    const household = budgets.find((budget) => budget.memberId === null)
    const person = budgets.find((budget) => budget.memberId === h.memberA)
    const dashboard = data<{ byCategory: { amountMinor: number }[] }>(summary).byCategory
    expect(household?.spentMinor).toBe(150_000)
    expect(household?.pct).toBe(15)
    expect(person?.spentMinor).toBe(100_000)
    expect(person?.memberName).toBeTruthy()
    expect(dashboard.reduce((sum, row) => sum + row.amountMinor, 0)).toBe(household?.spentMinor)
  })

  it('expected_by_today_only_current_month', async () => {
    const h = await home()
    await createBudget(h, { categoryId: await categoryId(h, 'Groceries'), amountMinor: 3_100_000 })

    const now = await listBudgets(h)
    const past = await listBudgets(h, '2020-01')

    const [row] = data<Overview>(now).budgets
    expect(data<Overview>(now).month).toBe(currentMonth())
    expect(row?.expectedByTodayMinor).toBeGreaterThan(0)
    expect(row?.expectedByTodayMinor).toBeLessThanOrEqual(3_100_000)
    expect(data<Overview>(past).budgets[0]?.expectedByTodayMinor).toBeNull()
  })

  it('three_month_average', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    await addLine(h, groceries, 30_000, '2026-02-10')
    await addLine(h, groceries, 60_000, '2026-03-10')
    await addLine(h, groceries, 90_000, '2026-04-10')
    await addLine(h, groceries, 999_000, '2026-01-31')
    await createBudget(h, { categoryId: groceries, amountMinor: 1_000_000 })

    const response = await listBudgets(h, '2026-05')

    expect(data<Overview>(response).budgets[0]?.threeMonthAverageMinor).toBe(60_000)
  })

  it('average_for_a_new_budget', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    const child = await request(app)
      .post(path(h, '/categories'))
      .set('Authorization', `Bearer ${h.token}`)
      .send({ name: 'Fresh produce', kind: 'spend', parentId: groceries })
    const childId = data<{ id: string }>(child).id
    await addLine(h, groceries, 30_000, '2026-02-10', { memberId: h.memberA })
    await addLine(h, childId, 60_000, '2026-03-10', { memberId: h.memberB })
    await addLine(h, groceries, 90_000, '2026-04-10', { memberId: h.memberA })
    await addLine(h, groceries, 999_000, '2026-01-31')
    await addLine(h, groceries, 999_000, '2026-05-01')
    await addLine(h, groceries, 15_000, '2026-04-11', { direction: 'credit', flags: ['refund'] })

    const household = await averageOf(h, `categoryId=${groceries}&month=2026-05`)
    const person = await averageOf(h, `categoryId=${groceries}&memberId=${h.memberA}&month=2026-05`)

    expect(household.status).toBe(200)
    // (30,000 + 60,000 + 90,000 - 15,000) / 3, the same rule as a budget row's average.
    expect(data<{ threeMonthAverageMinor: number }>(household)).toEqual({
      threeMonthAverageMinor: 55_000,
    })
    expect(data<{ threeMonthAverageMinor: number }>(person).threeMonthAverageMinor).toBe(40_000)
    await createBudget(h, { categoryId: groceries, amountMinor: 1_000_000 })
    const listed = await listBudgets(h, '2026-05')
    expect(data<Overview>(listed).budgets[0]?.threeMonthAverageMinor).toBe(55_000)
  })

  it('average_validates_like_budgets', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    const [income] = await sql<{ id: string }[]>`
      select id from finance_categories where tenant_id = ${h.tenant.id} and kind = 'income' limit 1`
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: h.tenant.id,
      role: 'viewer',
    })
    const stranger = await createTrackedUser()

    const missing = await averageOf(h, 'month=2026-05')
    const badMonth = await averageOf(h, `categoryId=${groceries}&month=2026-13`)
    const incomeAverage = await averageOf(h, `categoryId=${income!.id}`)
    const foreignCategory = await averageOf(h, `categoryId=${randomUUID()}`)
    const foreignMember = await averageOf(h, `categoryId=${groceries}&memberId=${randomUUID()}`)
    const extra = await averageOf(h, `categoryId=${groceries}&other=1`)
    const asViewer = await averageOf(h, `categoryId=${groceries}`, strongSessionToken(viewer))
    const asStranger = await averageOf(h, `categoryId=${groceries}`, strongSessionToken(stranger))

    for (const response of [
      missing,
      badMonth,
      incomeAverage,
      foreignCategory,
      foreignMember,
      extra,
    ]) {
      expect(response.status).toBe(400)
    }
    expect(
      (incomeAverage.body as { errors: Record<string, string[]> }).errors.categoryId
    ).toHaveLength(1)
    expect(
      (foreignMember.body as { errors: Record<string, string[]> }).errors.memberId
    ).toHaveLength(1)
    expect(asViewer.status).toBe(200)
    expect(data<{ threeMonthAverageMinor: number }>(asViewer).threeMonthAverageMinor).toBe(0)
    expect(asStranger.status).toBe(404)
  })

  it('reports_accounts_without_coverage', async () => {
    const h = await home()
    const accounts = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
      values (${h.tenant.id}, 'hdfc', 'credit_card', 'Behind Card', '1111'),
             (${h.tenant.id}, 'hdfc', 'credit_card', 'Empty Card', '2222'),
             (${h.tenant.id}, 'hdfc', 'credit_card', 'Old Card', '3333')
      returning id`
    await sql`
      insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_end)
      values (${h.tenant.id}, ${accounts[0]!.id}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', '2026-03-15'),
             (${h.tenant.id}, ${accounts[2]!.id}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', '2026-02-28')`

    const response = await listBudgets(h, '2026-03')

    const overview = data<Overview>(response)
    // No statement reaches 1 March: none. One ends inside March: partial.
    expect(overview.uncoveredAccountIds.toSorted()).toEqual(
      [accounts[1]!.id, accounts[2]!.id].toSorted()
    )
    expect(overview.partialAccountIds).toEqual([accounts[0]!.id])
    expect(overview.dataThrough).toEqual(
      expect.arrayContaining([
        { accountId: accounts[0]!.id, name: 'Behind Card', periodEnd: '2026-03-15' },
        { accountId: accounts[1]!.id, name: 'Empty Card', periodEnd: null },
        { accountId: accounts[2]!.id, name: 'Old Card', periodEnd: '2026-02-28' },
        { accountId: h.accountId, name: 'Joint Savings', periodEnd: '2099-12-31' },
      ])
    )
  })

  it('net_refund_month', async () => {
    const h = await home()
    const shopping = await categoryId(h, 'Shopping')
    await addLine(h, shopping, 40_000, '2026-03-02')
    await addLine(h, shopping, 140_000, '2026-03-03', { direction: 'credit', flags: ['refund'] })
    await createBudget(h, { categoryId: shopping, amountMinor: 500_000 })

    const response = await listBudgets(h, '2026-03')

    const [row] = data<Overview>(response).budgets
    expect(row?.spentMinor).toBe(-100_000)
    expect(row?.remainingMinor).toBe(600_000)
    expect(row?.pct).toBe(0)
  })

  it('soft_deleted_category', async () => {
    const h = await home()
    const shopping = await categoryId(h, 'Shopping')
    await createBudget(h, { categoryId: shopping, amountMinor: 500_000 })
    await createBudget(h, { categoryId: await categoryId(h, 'Groceries'), amountMinor: 500_000 })
    // Categories are never deleted; one that stops being a spend category is the nearest case.
    await sql`update finance_categories set kind = 'income' where id = ${shopping}`

    const response = await listBudgets(h, '2026-03')

    expect(response.status).toBe(200)
    expect(data<Overview>(response).budgets.map((budget) => budget.categoryName)).toEqual([
      'Groceries',
    ])
  })

  it('non_member_404', async () => {
    const h = await home()
    const stranger = await createTrackedUser()
    const strangerToken = strongSessionToken(stranger)

    const read = await listBudgets(h, '2026-03', strangerToken)
    const write = await createBudget(
      h,
      { categoryId: await categoryId(h, 'Groceries'), amountMinor: 1 },
      strangerToken
    )
    const badMonth = await listBudgets(h, '2026-13')

    expect(read.status).toBe(404)
    expect(write.status).toBe(404)
    expect(badMonth.status).toBe(400)
  })
})
