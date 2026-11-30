/**
 * @file The holdings read API: the household's current snapshots merged by
 * ISIN, filtered by person and date, stale after 45 days, without a removed
 * account, and a 404 for anyone outside the household.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const tenantIds: string[] = []

afterEach(async () => {
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * The holdings response's data, as far as these tests read it.
 */
interface HoldingsData {
  asOf: string | null
  dates: string[]
  accounts: {
    accountId: string
    name: string
    ownerName: string | null
    asOf: string
    stale: boolean
    needsReview: boolean
    mismatchMinor: number
  }[]
  totals: { total: { presentMinor: number; investedMinor: number } }
  rows: { isin: string; quantity: string; parts: unknown[] }[]
}

/**
 * Today in Asia/Kolkata, moved by days.
 * @param offset - Days to add; negative for the past.
 * @returns `YYYY-MM-DD`.
 */
function dayFromToday(offset: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  return new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
}

/**
 * A household, its owner and two people with a broker account each.
 */
async function household(): Promise<{
  owner: User
  token: string
  tenant: Tenant
  memberA: string
  memberB: string
  accountA: string
  accountB: string
}> {
  const owner = await createTrackedUser({ firstName: 'Arun', lastName: 'Mehta' })
  const tenant = await tenantRepository.create({
    name: 'Holdings Api Home',
    slug: `holdings-api-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  // The first read seeds the household's people and categories.
  await request(app)
    .get(`/api/v1/tenants/${tenant.slug}/finance/accounts`)
    .set('Authorization', `Bearer ${token}`)
  const [memberA] = await sql<{ id: string }[]>`
    insert into finance_members (tenant_id, display_name) values (${tenant.id}, 'Test Holder A') returning id`
  const [memberB] = await sql<{ id: string }[]>`
    insert into finance_members (tenant_id, display_name) values (${tenant.id}, 'Test Holder B') returning id`
  const accountA = await brokerAccount(tenant.id, '1111', memberA!.id)
  const accountB = await brokerAccount(tenant.id, '2222', memberB!.id)
  return {
    owner,
    token,
    tenant,
    memberA: memberA!.id,
    memberB: memberB!.id,
    accountA,
    accountB,
  }
}

/**
 * A broker account.
 * @param tenantId - The household.
 * @param mask - Its last four digits.
 * @param ownerMemberId - Its owner.
 * @returns The account id.
 */
async function brokerAccount(
  tenantId: string,
  mask: string,
  ownerMemberId: string
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, statement_format, name, number_mask, owner_member_id)
    values (${tenantId}, 'zerodha', 'broker', 'zerodha_holdings', ${`Zerodha ${mask}`}, ${mask}, ${ownerMemberId})
    returning id`
  return row!.id
}

/**
 * Store a current snapshot with one holding of `INE000000001`.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param asOf - The snapshot date.
 * @param quantity - The held units.
 * @param options - A failed-check status and difference, when the upload needs review.
 */
async function snapshot(
  tenantId: string,
  accountId: string,
  asOf: string,
  quantity: number,
  options: { differenceMinor?: number } = {}
): Promise<void> {
  const isReview = options.differenceMinor !== undefined
  const [statement] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, reconciliation)
    values (${tenantId}, ${accountId}, 'k', ${randomUUID().replaceAll('-', '').padEnd(64, '0')}, 1,
      ${isReview ? 'needs_review' : 'imported'},
      ${JSON.stringify(
        isReview
          ? {
              ok: false,
              parser_ok: false,
              checks: [
                {
                  name: 'present_total',
                  expected_minor: 0,
                  actual_minor: 0,
                  difference_minor: options.differenceMinor,
                },
              ],
            }
          : { ok: true, parser_ok: true, checks: [] }
      )}::jsonb)
    returning id`
  const [inserted] = await sql<{ id: string }[]>`
    insert into finance_holding_snapshots (tenant_id, account_id, statement_id, as_of, is_current)
    values (${tenantId}, ${accountId}, ${statement!.id}, ${asOf}, true) returning id`
  await sql`
    insert into finance_holdings (tenant_id, snapshot_id, asset_class, symbol, isin, quantity, quantity_available,
      quantity_pledged_margin, quantity_pledged_loan, quantity_discrepant, average_price_minor, last_price_minor,
      invested_minor, present_minor, pnl_minor, line_no)
    values (${tenantId}, ${inserted!.id}, 'equity', 'TESTCO', 'INE000000001', ${quantity}, ${quantity},
      0, 0, 0, 10000, 12000, ${quantity * 10_000}, ${quantity * 12_000}, ${quantity * 2000}, 1)`
}

/**
 * Read the holdings.
 * @param fixture - The household.
 * @param query - The query string, with its `?`, or empty.
 * @returns The response.
 */
async function read(
  fixture: { tenant: Tenant; token: string },
  query = ''
): Promise<{ status: number; data: HoldingsData }> {
  const response = await request(app)
    .get(`/api/v1/tenants/${fixture.tenant.slug}/finance/holdings${query}`)
    .set('Authorization', `Bearer ${fixture.token}`)
  return { status: response.status, data: (response.body as { data: HoldingsData }).data }
}

describe('GET /finance/holdings', () => {
  it('merges the same ISIN across accounts, each with its own date (member_filter_limits_accounts)', async () => {
    const fixture = await household()
    await snapshot(fixture.tenant.id, fixture.accountA, dayFromToday(-3), 10)
    await snapshot(fixture.tenant.id, fixture.accountB, dayFromToday(-1), 5)

    const all = await read(fixture)
    expect(all.status).toBe(200)
    expect(all.data.rows).toHaveLength(1)
    expect(all.data.rows[0]).toMatchObject({ isin: 'INE000000001', quantity: '15' })
    expect(all.data.rows[0]!.parts).toHaveLength(2)
    expect(
      all.data.accounts.map((account) => [account.name, account.ownerName, account.asOf])
    ).toEqual(
      expect.arrayContaining([
        ['Zerodha 1111', 'Test Holder A', dayFromToday(-3)],
        ['Zerodha 2222', 'Test Holder B', dayFromToday(-1)],
      ])
    )
    expect(all.data.asOf).toBe(dayFromToday(-1))
    expect(all.data.dates).toEqual([dayFromToday(-1), dayFromToday(-3)])

    const onlyA = await read(fixture, `?memberId=${fixture.memberA}`)
    expect(onlyA.data.accounts).toHaveLength(1)
    expect(onlyA.data.rows[0]).toMatchObject({ quantity: '10' })
    expect(onlyA.data.rows[0]!.parts).toHaveLength(1)
    expect(onlyA.data.totals.total.presentMinor).toBe(120_000)
  })

  it('stale_after_45_days', async () => {
    const fixture = await household()
    await snapshot(fixture.tenant.id, fixture.accountA, dayFromToday(-46), 1)
    await snapshot(fixture.tenant.id, fixture.accountB, dayFromToday(-45), 1)

    const { data } = await read(fixture)

    const byName = Object.fromEntries(data.accounts.map((account) => [account.name, account.stale]))
    expect(byName).toEqual({ 'Zerodha 1111': true, 'Zerodha 2222': false })
  })

  it('a historical asOf is never stale; the latest view still is', async () => {
    const fixture = await household()
    await snapshot(fixture.tenant.id, fixture.accountA, dayFromToday(-100), 1)

    const historical = await read(fixture, `?asOf=${dayFromToday(-90)}`)
    expect(historical.data.accounts.map((account) => account.stale)).toEqual([false])

    const latest = await read(fixture)
    expect(latest.data.accounts.map((account) => account.stale)).toEqual([true])
  })

  it('as_of_picks_latest_on_or_before', async () => {
    const fixture = await household()
    await snapshot(fixture.tenant.id, fixture.accountA, dayFromToday(-10), 4)
    await snapshot(fixture.tenant.id, fixture.accountA, dayFromToday(-5), 6)

    const middle = await read(fixture, `?asOf=${dayFromToday(-7)}`)
    expect(middle.data.accounts[0]!.asOf).toBe(dayFromToday(-10))
    expect(middle.data.rows[0]!.quantity).toBe('4')
    expect(middle.data.dates).toEqual([dayFromToday(-5), dayFromToday(-10)])

    const latest = await read(fixture)
    expect(latest.data.rows[0]!.quantity).toBe('6')
  })

  it('soft_deleted_account_excluded', async () => {
    const fixture = await household()
    await snapshot(fixture.tenant.id, fixture.accountA, dayFromToday(-3), 10)
    await snapshot(fixture.tenant.id, fixture.accountB, dayFromToday(-1), 5)
    await sql`update finance_accounts set deleted_at = now() where id = ${fixture.accountB}`

    const { data } = await read(fixture)

    expect(data.accounts.map((account) => account.accountId)).toEqual([fixture.accountA])
    expect(data.rows[0]!.quantity).toBe('10')
    expect(data.dates).toEqual([dayFromToday(-3)])
  })

  it('flags_a_failed_check_with_the_largest_difference', async () => {
    const fixture = await household()
    await snapshot(fixture.tenant.id, fixture.accountA, dayFromToday(-1), 10, {
      differenceMinor: -2500,
    })

    const { data } = await read(fixture)

    expect(data.accounts[0]).toMatchObject({ needsReview: true, mismatchMinor: 2500 })
  })

  it('answers_an_empty_household', async () => {
    const fixture = await household()

    const { status, data } = await read(fixture)

    expect(status).toBe(200)
    expect(data).toMatchObject({ asOf: null, dates: [], accounts: [], rows: [] })
  })

  it('rejects_a_bad_date', async () => {
    const fixture = await household()

    const { status } = await read(fixture, '?asOf=yesterday')

    expect(status).toBe(400)
  })

  it('non_member_404', async () => {
    const fixture = await household()
    const stranger = await createTrackedUser({ firstName: 'Sam', lastName: 'Rao' })

    const response = await request(app)
      .get(`/api/v1/tenants/${fixture.tenant.slug}/finance/holdings`)
      .set('Authorization', `Bearer ${strongSessionToken(stranger)}`)

    expect(response.status).toBe(404)
  })
})
