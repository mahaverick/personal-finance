/**
 * @file The shared spend rule against the real database: a debit counts, a
 * refund credit reduces it, transfers and card payments count nothing, a
 * category a person chose overrides the flags, a soft-deleted account's lines
 * are left out, and the total equals the summary's.
 */
import { randomUUID } from 'node:crypto'
import { sql as drizzleSql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import { spendLinesCte } from '@/repositories/finance-spend.sql'
import { FinanceSummaryRepository } from '@/repositories/finance-summary.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { db, sql } from '@/services/database.service'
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
 * Add a line to an account.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param statementId - The account's statement.
 * @param amountMinor - The amount in paise.
 * @param options - Direction, flags and the category a person chose.
 */
async function addLine(
  tenantId: string,
  accountId: string,
  statementId: string,
  amountMinor: number,
  options: { direction?: 'debit' | 'credit'; flags?: string[]; userCategoryId?: string } = {}
): Promise<void> {
  await sql`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags, category_id, category_source)
    values (${tenantId}, ${accountId}, ${statementId}, '2026-01-05', 'FAKESHOP', 'fakeshop',
            ${amountMinor}, ${options.direction ?? 'debit'}, ${randomUUID().replaceAll('-', '').repeat(2)},
            ${options.flags ?? []}::text[], ${options.userCategoryId ?? null},
            ${options.userCategoryId === undefined ? null : 'user'})`
}

describe('spendLinesCte', () => {
  it('spend_rule_matches_summary', async () => {
    const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
    const tenant = await tenantRepository.create({
      name: 'Spend Home',
      slug: `spend-${randomUUID()}`,
      ownerId: owner.id,
    })
    tenantIds.push(tenant.id)
    await request(app)
      .get(`/api/v1/tenants/${tenant.slug}/finance/categories`)
      .set('Authorization', `Bearer ${strongSessionToken(owner)}`)
    const accounts = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
      values (${tenant.id}, 'hdfc', 'savings', 'Savings', '1234'),
             (${tenant.id}, 'hdfc', 'savings', 'Closed', '9999')
      returning id`
    const [liveId, closedId] = [accounts[0]!.id, accounts[1]!.id]
    const statements = await sql<{ id: string }[]>`
      insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status)
      values (${tenant.id}, ${liveId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported'),
             (${tenant.id}, ${closedId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported')
      returning id`
    const [liveStatement, closedStatement] = [statements[0]!.id, statements[1]!.id]
    const [spendCategory] = await sql<{ id: string }[]>`
      select id from finance_categories where tenant_id = ${tenant.id} and kind = 'spend' limit 1`

    await addLine(tenant.id, liveId, liveStatement, 1000)
    await addLine(tenant.id, liveId, liveStatement, 300, { direction: 'credit', flags: ['refund'] })
    await addLine(tenant.id, liveId, liveStatement, 500, { flags: ['transfer'] })
    await addLine(tenant.id, liveId, liveStatement, 700, { flags: ['card_payment'] })
    await addLine(tenant.id, liveId, liveStatement, 200, {
      flags: ['transfer'],
      userCategoryId: spendCategory!.id,
    })
    await addLine(tenant.id, closedId, closedStatement, 400)
    await sql`update finance_accounts set deleted_at = now() where id = ${closedId}`

    const [row] = await db.execute<{ total: string }>(drizzleSql`
      with lines as (${spendLinesCte(tenant.id, '2026-01-01', '2026-01-31')})
      select coalesce(sum(spend), 0)::text as total from lines`)
    const summary = await new FinanceSummaryRepository().summarise(
      tenant.id,
      '2026-01-01',
      '2026-01-31'
    )

    expect(row!.total).toBe('900')
    expect(summary.spendMinor).toBe(900)

    const [filtered] = await db.execute<{ total: string }>(drizzleSql`
      with lines as (${spendLinesCte(tenant.id, '2026-01-01', '2026-01-31', drizzleSql`and t.amount_minor >= 1000`)})
      select coalesce(sum(spend), 0)::text as total from lines`)
    expect(filtered!.total).toBe('1000')
  })
})
