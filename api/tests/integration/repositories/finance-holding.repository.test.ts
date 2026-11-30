/**
 * @file The holdings repository against the real database: a snapshot keeps
 * its holdings, the latest upload of an account and date is the current one
 * (by upload time, not insert order), and the views read only current
 * snapshots of live broker accounts.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import type { FinanceStatementStatus } from '@/constants/finance.constants'
import type { Tenant } from '@/database/models/tenant.model'
import {
  FinanceHoldingRepository,
  type HoldingInput,
} from '@/repositories/finance-holding.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql, withTransaction } from '@/services/database.service'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'

const repository = new FinanceHoldingRepository()
const tenantRepository = new TenantRepository()
const tenantIds: string[] = []

afterEach(async () => {
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A household.
 * @returns The tenant.
 */
async function household(): Promise<Tenant> {
  const owner = await createTrackedUser({ firstName: 'Arun', lastName: 'Mehta' })
  const tenant = await tenantRepository.create({
    name: 'Holdings Home',
    slug: `holdings-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  return tenant
}

/**
 * A member of a household.
 * @param tenantId - The household.
 * @returns The member id.
 */
async function member(tenantId: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_members (tenant_id, display_name) values (${tenantId}, 'Test Holder')
    returning id`
  return row!.id
}

/**
 * A broker account.
 * @param tenantId - The household.
 * @param mask - Its last four digits.
 * @param ownerMemberId - Its owner, or null for a joint account.
 * @returns The account id.
 */
async function brokerAccount(
  tenantId: string,
  mask: string,
  ownerMemberId: string | null = null
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, statement_format, name, number_mask, owner_member_id)
    values (${tenantId}, 'zerodha', 'broker', 'zerodha_holdings', 'Zerodha', ${mask}, ${ownerMemberId})
    returning id`
  return row!.id
}

/**
 * An uploaded holdings file.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param createdAt - When it was uploaded.
 * @param status - Its status.
 * @returns The statement id.
 */
async function upload(
  tenantId: string,
  accountId: string,
  createdAt: string,
  status: FinanceStatementStatus = 'imported'
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, created_at)
    values (${tenantId}, ${accountId}, 'k', ${randomUUID().replaceAll('-', '').padEnd(64, '0')}, 1, ${status}, ${createdAt})
    returning id`
  return row!.id
}

/**
 * A holding with round numbers.
 * @param lineNo - Its sheet row.
 * @returns The holding.
 */
function holdingAt(lineNo: number): HoldingInput {
  return {
    assetClass: 'equity',
    symbol: `TESTCO${lineNo}`,
    isin: 'INE000000001',
    sector: null,
    instrumentType: null,
    quantity: '10.5',
    quantityAvailable: '10.5',
    quantityLongTerm: null,
    quantityPledgedMargin: '0',
    quantityPledgedLoan: '0',
    quantityDiscrepant: '0',
    averagePriceMinor: 10_000,
    lastPriceMinor: 12_000,
    investedMinor: 105_000,
    presentMinor: 126_000,
    pnlMinor: 21_000,
    lineNo,
  }
}

/**
 * Store a snapshot for an upload and make it current.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param statementId - The upload.
 * @param asOf - The snapshot date.
 * @returns The snapshot id.
 */
async function store(
  tenantId: string,
  accountId: string,
  statementId: string,
  asOf: string
): Promise<string> {
  return withTransaction(async (tx) => {
    const inserted = await repository.insertSnapshot(
      { tenantId, accountId, statementId, asOf },
      [holdingAt(1), holdingAt(2)],
      tx
    )
    await repository.setCurrent(accountId, asOf, tx)
    return inserted.id
  })
}

describe('FinanceHoldingRepository', () => {
  it('keeps a snapshot with its holdings and reads them back with exact quantities', async () => {
    const tenant = await household()
    const owner = await member(tenant.id)
    const accountId = await brokerAccount(tenant.id, '1234', owner)
    const statementId = await upload(tenant.id, accountId, '2026-11-30T10:00:00Z', 'needs_review')
    await sql`update finance_statements set reconciliation = '{"ok":false}'::jsonb where id = ${statementId}`
    await store(tenant.id, accountId, statementId, '2026-11-30')

    const [found] = await repository.currentSnapshots(tenant.id)

    expect(found).toMatchObject({
      ownerMemberId: owner,
      statementStatus: 'needs_review',
      reconciliation: { ok: false },
    })
    expect(found!.snapshot).toMatchObject({ accountId, asOf: '2026-11-30', isCurrent: true })
    expect(found!.holdings.map((row) => row.lineNo)).toEqual([1, 2])
    expect(found!.holdings[0]).toMatchObject({ quantity: '10.5', quantityLongTerm: null })
  })

  it('makes the latest upload current, not the latest insert, and promotes the next on delete', async () => {
    const tenant = await household()
    const accountId = await brokerAccount(tenant.id, '1234')
    const newer = await upload(tenant.id, accountId, '2026-12-02T10:00:00Z')
    const older = await upload(tenant.id, accountId, '2026-12-01T10:00:00Z')
    const newerSnapshot = await store(tenant.id, accountId, newer, '2026-11-30')
    // A retried old file is imported last but uploaded first: it must not win.
    const olderSnapshot = await store(tenant.id, accountId, older, '2026-11-30')

    const flags = await sql<{ id: string; is_current: boolean }[]>`
      select id, is_current from finance_holding_snapshots where account_id = ${accountId}`
    expect(flags.find((row) => row.id === newerSnapshot)!.is_current).toBe(true)
    expect(flags.find((row) => row.id === olderSnapshot)!.is_current).toBe(false)

    await withTransaction(async (tx) => {
      await sql`delete from finance_statements where id = ${newer}`
      await repository.setCurrent(accountId, '2026-11-30', tx)
    })
    const [after] = await repository.currentSnapshots(tenant.id)
    expect(after!.snapshot.id).toBe(olderSnapshot)

    await withTransaction(async (tx) => {
      await sql`delete from finance_statements where id = ${older}`
      await repository.setCurrent(accountId, '2026-11-30', tx)
    })
    expect(await repository.snapshotDates(tenant.id)).toEqual([])
    const [holdings] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_holdings where tenant_id = ${tenant.id}`
    expect(holdings!.count).toBe(0)
  })

  it('reads the latest current snapshot per account on or before a date, for a member', async () => {
    const tenant = await household()
    const first = await member(tenant.id)
    const second = await member(tenant.id)
    const firstAccount = await brokerAccount(tenant.id, '1111', first)
    const secondAccount = await brokerAccount(tenant.id, '2222', second)
    await store(
      tenant.id,
      firstAccount,
      await upload(tenant.id, firstAccount, '2026-10-01T00:00:00Z'),
      '2026-10-01'
    )
    await store(
      tenant.id,
      firstAccount,
      await upload(tenant.id, firstAccount, '2026-11-01T00:00:00Z'),
      '2026-11-01'
    )
    await store(
      tenant.id,
      secondAccount,
      await upload(tenant.id, secondAccount, '2026-10-15T00:00:00Z'),
      '2026-10-15'
    )

    const latest = await repository.currentSnapshots(tenant.id)
    const asOfOctober = await repository.currentSnapshots(tenant.id, { asOf: '2026-10-20' })
    const onlySecond = await repository.currentSnapshots(tenant.id, { memberId: second })

    expect(latest.map((row) => row.snapshot.asOf).toSorted()).toEqual(['2026-10-15', '2026-11-01'])
    expect(asOfOctober.map((row) => row.snapshot.asOf).toSorted()).toEqual([
      '2026-10-01',
      '2026-10-15',
    ])
    expect(onlySecond.map((row) => row.snapshot.accountId)).toEqual([secondAccount])
    expect(await repository.snapshotDates(tenant.id)).toEqual([
      '2026-11-01',
      '2026-10-15',
      '2026-10-01',
    ])
    expect(await repository.snapshotDates(tenant.id, second)).toEqual(['2026-10-15'])
  })

  it('leaves out a soft-deleted account and another household', async () => {
    const tenant = await household()
    const other = await household()
    const accountId = await brokerAccount(tenant.id, '1234')
    const otherAccount = await brokerAccount(other.id, '1234')
    await store(
      tenant.id,
      accountId,
      await upload(tenant.id, accountId, '2026-11-01T00:00:00Z'),
      '2026-11-01'
    )
    await store(
      other.id,
      otherAccount,
      await upload(other.id, otherAccount, '2026-11-01T00:00:00Z'),
      '2026-11-01'
    )
    await sql`update finance_accounts set deleted_at = now() where id = ${accountId}`

    expect(await repository.currentSnapshots(tenant.id)).toEqual([])
    expect(await repository.snapshotDates(tenant.id)).toEqual([])
    expect(await repository.snapshotDates(other.id)).toEqual(['2026-11-01'])
  })
})
