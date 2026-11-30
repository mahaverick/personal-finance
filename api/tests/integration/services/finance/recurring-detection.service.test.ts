/**
 * @file Recurring detection against the real database: it suggests monthly
 * items from savings account lines, never from card payments or a card
 * account, never again for a dismissed or already stored item, runs after an
 * import's reconcile pass, and its endpoint is for editors. Amounts are
 * synthetic paise.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import { FinanceExpectedItemRepository } from '@/repositories/finance-expected-item.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { reconcileQuietly } from '@/services/finance/finance-reconcile.service'
import {
  detectRecurring,
  detectRecurringQuietly,
} from '@/services/finance/recurring-detection.service'
import { logger } from '@/services/logger.service'
import { truncateAuditLogs } from '../../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'
import { request } from '../../../helpers/request'
import { strongSessionToken } from '../../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const membershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []
let maskCounter = 0

const TODAY = '2027-06-20'
const RENT_DAYS = ['2027-03-05', '2027-04-05', '2027-05-05', '2027-06-05']

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A household with an owner, a savings account and a statement for its lines.
 */
interface Home {
  tenant: Tenant
  token: string
  ownerId: string
  savingsId: string
  statementId: string
}

/**
 * Add an account.
 * @param tenantId - The household.
 * @param kind - The account kind.
 * @param name - The account name.
 * @returns The account id.
 */
async function addAccount(tenantId: string, kind: string, name: string): Promise<string> {
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenantId}, 'hdfc', ${kind}, ${name}, ${String(2000 + (maskCounter += 1))}) returning id`
  return account!.id
}

/**
 * Add a statement.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @returns The statement id.
 */
async function addStatement(tenantId: string, accountId: string): Promise<string> {
  const [statement] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_end)
    values (${tenantId}, ${accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', '2099-12-31')
    returning id`
  return statement!.id
}

/**
 * A fresh household.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Detect Home',
    slug: `detect-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  await request(app)
    .get(`/api/v1/tenants/${tenant.slug}/finance/categories`)
    .set('Authorization', `Bearer ${token}`)
  const savingsId = await addAccount(tenant.id, 'savings', 'Salary account')
  return {
    tenant,
    token,
    ownerId: owner.id,
    savingsId,
    statementId: await addStatement(tenant.id, savingsId),
  }
}

/**
 * Add a line.
 * @param h - The household.
 * @param postedOn - The day.
 * @param options - The merchant, amount, flags, direction and account.
 * @param options.merchant - The normalised merchant.
 * @param options.amountMinor - The amount.
 * @param options.flags - The flags.
 * @param options.direction - debit or credit.
 * @param options.accountId - The account; the savings account by default.
 * @param options.statementId - The statement; the household's by default.
 */
async function addLine(
  h: Home,
  postedOn: string,
  options: {
    merchant?: string
    amountMinor?: number
    flags?: string[]
    direction?: 'debit' | 'credit'
    accountId?: string
    statementId?: string
  } = {}
): Promise<void> {
  const merchant = options.merchant ?? 'TEST RENT'
  await sql`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags)
    values (${h.tenant.id}, ${options.accountId ?? h.savingsId}, ${options.statementId ?? h.statementId}, ${postedOn},
            ${merchant}, ${merchant}, ${options.amountMinor ?? 2_500_000}, ${options.direction ?? 'debit'},
            ${randomUUID().replaceAll('-', '').repeat(2)}, ${options.flags ?? []}::text[])`
}

/**
 * Add a monthly run of lines.
 * @param h - The household.
 * @param options - As `addLine`.
 */
async function addRun(h: Home, options: Parameters<typeof addLine>[2] = {}): Promise<void> {
  for (const day of RENT_DAYS) await addLine(h, day, options)
}

/**
 * Add four lines 30 days apart, the latest 5 days ago, so a run ending now reads as monthly.
 * @param h - The household.
 * @param options - As `addLine`.
 */
async function addRecentRun(h: Home, options: Parameters<typeof addLine>[2] = {}): Promise<void> {
  for (const age of [95, 65, 35, 5]) {
    const postedOn = new Date(Date.now() - age * 86_400_000).toISOString().slice(0, 10)
    await addLine(h, postedOn, options)
  }
}

/**
 * The household's items.
 * @param h - The household.
 * @returns The rows.
 */
async function items(h: Home) {
  return sql<
    {
      name: string
      status: string
      source: string
      match_merchant: string
      direction: string
      amount_minor: string
      starts_on: string
      schedule: unknown
    }[]
  >`
    select name, status, source, match_merchant, direction, amount_minor, starts_on::text, schedule
    from finance_expected_items where tenant_id = ${h.tenant.id} order by name`
}

/**
 * Call the endpoint.
 * @param h - The household.
 * @param token - The caller's token.
 * @returns The response.
 */
function detect(h: Home, token: string): Promise<Response> {
  return request(app)
    .post(`/api/v1/tenants/${h.tenant.slug}/finance/expected-items/detect`)
    .set('Authorization', `Bearer ${token}`)
    .send({})
}

describe('detectRecurring', () => {
  it('suggests_monthly_items', async () => {
    const h = await home()
    await addRun(h)

    const result = await detectRecurring(h.tenant.id, TODAY)

    expect(result).toEqual({ suggested: 1 })
    expect(await items(h)).toEqual([
      {
        name: 'TEST RENT',
        status: 'suggested',
        source: 'detected',
        match_merchant: 'TEST RENT',
        direction: 'outflow',
        amount_minor: '2500000',
        starts_on: '2027-06-06',
        schedule: { kind: 'monthly', day: 5 },
      },
    ])
    expect(await detectRecurring(h.tenant.id, TODAY)).toEqual({ suggested: 0 })
  })

  it('never_suggests_card_payments', async () => {
    const h = await home()
    const cardId = await addAccount(h.tenant.id, 'credit_card', 'Card A')
    const cardStatementId = await addStatement(h.tenant.id, cardId)
    await addRun(h, { merchant: 'CARD A BILL', flags: ['card_payment'] })
    await addRun(h, { merchant: 'TEST INTEREST', flags: ['interest'] })
    await addRun(h, { merchant: 'TEST FEE', flags: ['fee'] })
    await addRun(h, { merchant: 'TEST REFUND', flags: ['refund'], direction: 'credit' })
    await addRun(h, { merchant: 'FAKESHOP', accountId: cardId, statementId: cardStatementId })

    const result = await detectRecurring(h.tenant.id, TODAY)

    expect(result).toEqual({ suggested: 0 })
    expect(await items(h)).toEqual([])
  })

  it('stopped_pattern_with_only_flagged_recent_lines_not_suggested', async () => {
    const h = await home()
    for (const day of ['2026-11-05', '2026-12-05', '2027-01-05', '2027-02-05']) {
      await addLine(h, day)
    }
    await addLine(h, '2027-06-05', { merchant: 'CARD A BILL', flags: ['card_payment'] })
    await addLine(h, '2027-06-10', {
      merchant: 'TEST INTEREST',
      flags: ['interest'],
      direction: 'credit',
    })

    const result = await detectRecurring(h.tenant.id, TODAY)

    expect(result).toEqual({ suggested: 0 })
    expect(await items(h)).toEqual([])
  })

  it('dismissed_stays_dismissed', async () => {
    const h = await home()
    await addRun(h)
    await detectRecurring(h.tenant.id, TODAY)
    await sql`update finance_expected_items set status = 'dismissed' where tenant_id = ${h.tenant.id}`

    const result = await detectRecurring(h.tenant.id, TODAY)

    expect(result).toEqual({ suggested: 0 })
    const stored = await items(h)
    expect(stored.map((row) => row.status)).toEqual(['dismissed'])
  })

  it('confirmed_not_duplicated', async () => {
    const h = await home()
    await addRun(h)
    await sql`
      insert into finance_expected_items (tenant_id, account_id, name, direction, amount_minor, schedule, starts_on, match_merchant, source, status)
      values (${h.tenant.id}, ${h.savingsId}, 'Rent', 'outflow', 2500000, '{"kind":"monthly","day":5}'::jsonb, '2027-01-01', 'TEST RENT', 'user', 'confirmed')`

    const result = await detectRecurring(h.tenant.id, TODAY)

    expect(result).toEqual({ suggested: 0 })
    expect(await items(h)).toHaveLength(1)
  })

  it('coverage_compares_normalised_merchants', async () => {
    const h = await home()
    await addRun(h)
    // Typed by a person: lower case and extra spaces still cover the detected merchant.
    await sql`
      insert into finance_expected_items (tenant_id, account_id, name, direction, amount_minor, schedule, starts_on, match_merchant, source, status)
      values (${h.tenant.id}, ${h.savingsId}, 'Rent', 'outflow', 2500000, '{"kind":"monthly","day":5}'::jsonb, '2027-01-01', ' test   rent ', 'user', 'confirmed')`

    expect(await detectRecurring(h.tenant.id, TODAY)).toEqual({ suggested: 0 })
    expect(await items(h)).toHaveLength(1)
  })

  it('a_deleted_item_does_not_cover', async () => {
    const h = await home()
    await addRun(h)
    await sql`
      insert into finance_expected_items (tenant_id, account_id, name, direction, amount_minor, schedule, starts_on, match_merchant, source, status, deleted_at)
      values (${h.tenant.id}, ${h.savingsId}, 'Rent', 'outflow', 2500000, '{"kind":"monthly","day":5}'::jsonb, '2027-01-01', 'TEST RENT', 'user', 'confirmed', now())`

    expect(await detectRecurring(h.tenant.id, TODAY)).toEqual({ suggested: 1 })
  })

  it('reconcile_runs_detection', async () => {
    const h = await home()
    await addRecentRun(h, { merchant: 'FAKESHOP RENT' })

    await reconcileQuietly(h.tenant.id, undefined, { useAi: false })

    const stored = await items(h)
    expect(stored.map((row) => [row.name, row.status])).toEqual([['FAKESHOP RENT', 'suggested']])
  })
})

describe('detectRecurringQuietly', () => {
  it('swallows_and_logs_a_failure', async () => {
    const failure = new Error('boom')
    const read = vi
      .spyOn(FinanceExpectedItemRepository.prototype, 'listDetectionLines')
      .mockRejectedValue(failure)
    const log = vi.spyOn(logger, 'error').mockImplementation(() => logger)

    await expect(detectRecurringQuietly('tenant-x')).resolves.toBeUndefined()

    expect(log).toHaveBeenCalledWith(expect.any(String), { error: failure, tenantId: 'tenant-x' })
    read.mockRestore()
    log.mockRestore()
  })
})

describe('POST /finance/expected-items/detect', () => {
  it('detect_endpoint_editor_only', async () => {
    const h = await home()
    const viewer = await createTrackedUser({ firstName: 'Vik', lastName: 'Rao' })
    await membershipRepository.create({ userId: viewer.id, tenantId: h.tenant.id, role: 'viewer' })
    const outsider = await createTrackedUser({ firstName: 'Out', lastName: 'Sider' })
    await addRecentRun(h)

    const asViewer = await detect(h, strongSessionToken(viewer))
    const asOutsider = await detect(h, strongSessionToken(outsider))
    const asOwner = await detect(h, h.token)
    const again = await detect(h, h.token)

    expect(asViewer.status).toBe(403)
    expect(asOutsider.status).toBe(404)
    expect(asOwner.status).toBe(200)
    expect((asOwner.body as { data: unknown }).data).toEqual({ suggested: 1 })
    expect((again.body as { data: unknown }).data).toEqual({ suggested: 0 })
  })
})
