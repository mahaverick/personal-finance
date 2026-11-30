/**
 * @file The spend targets API: an editor writes and any member reads; the
 * spend counts the shared rule on one account within the period, leaving out
 * interest and fee lines (reported apart) and excluded categories with their
 * children; a target on a removed account is omitted.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const userMembershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []
let maskCounter = 0

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * One target of the GET response.
 */
interface TargetRow {
  id: string
  name: string
  accountId: string
  accountName: string
  accountKind: string
  amountMinor: number
  startsOn: string
  endsOn: string
  excludedCategoryIds: string[]
  spentMinor: number
  interestMinor: number
  dataThrough: string | null
  remainingMinor: number
  pct: number
  monthsLeft: number
  requiredMonthlyMinor: number | null
  recentMonthlyMinor: number
  projectedMinor: number
  status: string
  hasPeriodData: boolean
  awaitingFinalStatement: boolean
}

/**
 * A household with an owner and one credit card with a statement.
 */
interface Home {
  tenant: Tenant
  token: string
  accountId: string
  statementId: string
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
 * Add an account and an imported statement reaching `periodEnd`.
 * @param tenantId - The household.
 * @param kind - The account kind.
 * @param name - The account name.
 * @param periodEnd - The statement's last day.
 * @returns The ids.
 */
async function addAccount(
  tenantId: string,
  kind: string,
  name: string,
  periodEnd: string
): Promise<{ accountId: string; statementId: string }> {
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenantId}, 'hdfc', ${kind}, ${name}, ${String(1000 + (maskCounter += 1))}) returning id`
  const [statement] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_end)
    values (${tenantId}, ${account!.id}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', ${periodEnd})
    returning id`
  return { accountId: account!.id, statementId: statement!.id }
}

/**
 * A fresh household with seeded categories and a card.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Target Home',
    slug: `target-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  await request(app)
    .get(`/api/v1/tenants/${tenant.slug}/finance/categories`)
    .set('Authorization', `Bearer ${token}`)
  const card = await addAccount(tenant.id, 'credit_card', 'FAKESHOP Card', '2026-11-20')
  return { tenant, token, ...card }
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
 * @param options - Account, statement and flags.
 * @param options.accountId - The account; the household's card by default.
 * @param options.statementId - The statement; the household's by default.
 * @param options.flags - Flags, such as `interest`.
 */
async function addLine(
  h: Home,
  categoryOf: string,
  amountMinor: number,
  postedOn: string,
  options: { accountId?: string; statementId?: string; flags?: string[] } = {}
): Promise<void> {
  await sql`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags, category_id, category_source)
    values (${h.tenant.id}, ${options.accountId ?? h.accountId}, ${options.statementId ?? h.statementId}, ${postedOn}, 'FAKESHOP', 'FAKESHOP',
            ${amountMinor}, 'debit', ${randomUUID().replaceAll('-', '').repeat(2)},
            ${options.flags ?? []}::text[], ${categoryOf}, 'user')`
}

/**
 * Create a target through the API.
 * @param h - The household.
 * @param body - The body; defaults fill the rest.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function createTarget(h: Home, body: Record<string, unknown> = {}, token = h.token) {
  return request(app)
    .post(path(h, '/spend-targets'))
    .set('Authorization', `Bearer ${token}`)
    .send({
      accountId: h.accountId,
      name: 'Retention',
      amountMinor: 100_000_000,
      startsOn: '2026-01-01',
      endsOn: '2026-12-31',
      ...body,
    })
}

/**
 * Read the targets.
 * @param h - The household.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function listTargets(h: Home, token = h.token) {
  return request(app).get(path(h, '/spend-targets')).set('Authorization', `Bearer ${token}`)
}

describe('finance spend targets', () => {
  it('creates_lists_updates_deletes', async () => {
    const h = await home()

    const created = await createTarget(h)
    const id = data<{ id: string }>(created).id
    const patched = await request(app)
      .patch(path(h, `/spend-targets/${id}`))
      .set('Authorization', `Bearer ${h.token}`)
      .send({ name: 'Card target', amountMinor: 120_000_000 })
    const listed = await listTargets(h)
    const removed = await request(app)
      .delete(path(h, `/spend-targets/${id}`))
      .set('Authorization', `Bearer ${h.token}`)
    const after = await listTargets(h)

    expect(created.status).toBe(201)
    expect(patched.status).toBe(200)
    expect(data<{ targets: TargetRow[] }>(listed).targets).toEqual([
      expect.objectContaining({
        id,
        name: 'Card target',
        accountId: h.accountId,
        accountName: 'FAKESHOP Card',
        accountKind: 'credit_card',
        amountMinor: 120_000_000,
        startsOn: '2026-01-01',
        endsOn: '2026-12-31',
        excludedCategoryIds: [],
        spentMinor: 0,
        interestMinor: 0,
        dataThrough: '2026-11-20',
      }),
    ])
    expect(removed.status).toBe(204)
    expect(data<{ targets: TargetRow[] }>(after).targets).toEqual([])
  })

  it('excludes_interest_fee_and_categories', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    const shopping = await categoryId(h, 'Shopping')
    const child = await request(app)
      .post(path(h, '/categories'))
      .set('Authorization', `Bearer ${h.token}`)
      .send({ name: 'Fresh produce', kind: 'spend', parentId: groceries })
    const childId = data<{ id: string }>(child).id
    await addLine(h, shopping, 100_000, '2026-06-01')
    await addLine(h, groceries, 40_000, '2026-06-02')
    await addLine(h, childId, 30_000, '2026-06-03')
    await addLine(h, shopping, 5000, '2026-06-04', { flags: ['interest'] })
    await addLine(h, shopping, 2000, '2026-06-05', { flags: ['fee'] })
    await createTarget(h, { excludedCategoryIds: [groceries] })

    const response = await listTargets(h)

    const [target] = data<{ targets: TargetRow[] }>(response).targets
    expect(target?.spentMinor).toBe(100_000)
    expect(target?.interestMinor).toBe(7000)
  })

  it('counts_only_period_and_account', async () => {
    const h = await home()
    const shopping = await categoryId(h, 'Shopping')
    const other = await addAccount(h.tenant.id, 'credit_card', 'FAKESHOP Other', '2026-11-20')
    await addLine(h, shopping, 10_000, '2025-12-31')
    await addLine(h, shopping, 20_000, '2026-01-01')
    await addLine(h, shopping, 30_000, '2026-12-31')
    await addLine(h, shopping, 40_000, '2027-01-01')
    await addLine(h, shopping, 50_000, '2026-07-01', other)
    await createTarget(h)

    const response = await listTargets(h)

    expect(data<{ targets: TargetRow[] }>(response).targets[0]?.spentMinor).toBe(50_000)
  })

  it('interest_reported', async () => {
    const h = await home()
    const shopping = await categoryId(h, 'Shopping')
    await addLine(h, shopping, 8000, '2026-05-01', { flags: ['interest'] })
    await addLine(h, shopping, 1500, '2026-05-02', { flags: ['fee'] })
    await addLine(h, shopping, 9999, '2027-05-02', { flags: ['fee'] })
    await createTarget(h)

    const response = await listTargets(h)

    const [target] = data<{ targets: TargetRow[] }>(response).targets
    expect(target?.interestMinor).toBe(9500)
    expect(target?.spentMinor).toBe(0)
  })

  it('recent_spend_ends_at_data_through', async () => {
    const h = await home()
    const shopping = await categoryId(h, 'Shopping')
    // dataThrough is 2026-11-20: the window is 2026-08-23 to 2026-11-20.
    await addLine(h, shopping, 300_000, '2026-08-22')
    await addLine(h, shopping, 90_000, '2026-08-23')
    await addLine(h, shopping, 60_000, '2026-11-20')
    await addLine(h, shopping, 500_000, '2026-11-25')
    await createTarget(h)

    const response = await listTargets(h)

    const [target] = data<{ targets: TargetRow[] }>(response).targets
    expect(target?.spentMinor).toBe(950_000)
    // 150,000 over the 90-day window's 90 / 30.44 months.
    expect(target?.recentMonthlyMinor).toBe(Math.round(150_000 / (90 / 30.44)))
    expect(target?.hasPeriodData).toBe(true)
  })

  it('removed_account_excluded', async () => {
    const h = await home()
    await createTarget(h)
    await sql`update finance_accounts set deleted_at = now() where id = ${h.accountId}`

    const response = await listTargets(h)

    expect(response.status).toBe(200)
    expect(data<{ targets: TargetRow[] }>(response).targets).toEqual([])
  })

  it('rejects_non_card_or_savings_account', async () => {
    const h = await home()
    const broker = await addAccount(h.tenant.id, 'broker', 'FAKESHOP Broker', '2026-11-20')
    const removed = await addAccount(h.tenant.id, 'credit_card', 'FAKESHOP Old', '2026-11-20')
    await sql`update finance_accounts set deleted_at = now() where id = ${removed.accountId}`

    const onBroker = await createTarget(h, { accountId: broker.accountId })
    const onRemoved = await createTarget(h, { accountId: removed.accountId })
    const onForeign = await createTarget(h, { accountId: randomUUID() })
    const badCategory = await createTarget(h, {
      excludedCategoryIds: [randomUUID()],
    })

    for (const response of [onBroker, onRemoved, onForeign]) {
      expect(response.status).toBe(400)
      expect((response.body as { errors: Record<string, string[]> }).errors.accountId).toHaveLength(
        1
      )
    }
    expect(badCategory.status).toBe(400)
    expect(
      (badCategory.body as { errors: Record<string, string[]> }).errors.excludedCategoryIds
    ).toHaveLength(1)
  })

  it('ends_before_start_400', async () => {
    const h = await home()
    const created = await createTarget(h)
    const id = data<{ id: string }>(created).id

    const equal = await createTarget(h, {
      startsOn: '2026-04-01',
      endsOn: '2026-04-01',
    })
    const reversed = await createTarget(h, {
      startsOn: '2027-04-01',
      endsOn: '2026-04-01',
    })
    const patched = await request(app)
      .patch(path(h, `/spend-targets/${id}`))
      .set('Authorization', `Bearer ${h.token}`)
      .send({ endsOn: '2025-12-01' })
    const badDate = await createTarget(h, { startsOn: '2026-02-30' })
    const impossible = await createTarget(h, { startsOn: '2027-13-45' })
    const notADate = await createTarget(h, { endsOn: 'tomorrow' })
    const longName = await createTarget(h, { name: 'x'.repeat(81) })

    expect(equal.status).toBe(400)
    expect(reversed.status).toBe(400)
    expect(patched.status).toBe(400)
    expect(badDate.status).toBe(400)
    expect(impossible.status).toBe(400)
    expect(notADate.status).toBe(400)
    expect(longName.status).toBe(400)
  })

  it('editor_only_writes', async () => {
    const h = await home()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: h.tenant.id,
      role: 'viewer',
    })
    const viewerToken = strongSessionToken(viewer)
    const created = await createTarget(h)
    const id = data<{ id: string }>(created).id

    const read = await listTargets(h, viewerToken)
    const refusedCreate = await createTarget(h, {}, viewerToken)
    const refusedPatch = await request(app)
      .patch(path(h, `/spend-targets/${id}`))
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ name: 'Nope' })
    const refusedDelete = await request(app)
      .delete(path(h, `/spend-targets/${id}`))
      .set('Authorization', `Bearer ${viewerToken}`)
    const stranger = await createTrackedUser()
    const strangerRead = await listTargets(h, strongSessionToken(stranger))

    expect(read.status).toBe(200)
    expect(data<{ targets: TargetRow[] }>(read).targets).toHaveLength(1)
    expect(refusedCreate.status).toBe(403)
    expect(refusedPatch.status).toBe(403)
    expect(refusedDelete.status).toBe(403)
    expect(strangerRead.status).toBe(404)
  })
})
