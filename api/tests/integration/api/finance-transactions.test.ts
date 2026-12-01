/**
 * @file The household transactions API: the list's filters combine and search
 * the description case-insensitively, a deleted account's rows leave the
 * list, an edit sets a person's category (or a note or person) and can save a
 * rule that reads the household's other rows, categories and rules are kept
 * per household, and every write refuses a viewer.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import type {
  FinanceCategoryView,
  FinanceRuleView,
  FinanceTransactionView,
} from '@/presenters/finance.presenter'
import { FinanceTransactionRepository } from '@/repositories/finance-transaction.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { matchTransfers } from '@/services/finance/transfer-matching.service'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const userMembershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A response envelope, read with `data` as `T`.
 */
interface Envelope<T> {
  data: T
  code?: string
  errors?: Record<string, string[]>
}

/**
 * A household with its owner, token, two accounts, a statement for each and the owner's person row.
 */
interface Home {
  tenant: Tenant
  token: string
  userId: string
  accountId: string
  otherAccountId: string
  statementId: string
  otherStatementId: string
  memberId: string
}

/**
 * Seed the household's categories and its people by reading them once.
 * @param tenant - The household.
 * @param token - The caller's token.
 */
async function seed(tenant: Tenant, token: string): Promise<void> {
  for (const path of ['categories', 'members']) {
    await request(app)
      .get(`/api/v1/tenants/${tenant.slug}/finance/${path}`)
      .set('Authorization', `Bearer ${token}`)
  }
}

/**
 * A fresh household.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Transaction Home',
    slug: `txn-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  await seed(tenant, token)
  const accounts = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Main', '1234'),
           (${tenant.id}, 'axis', 'savings', 'Second', '5678')
    returning id`
  const accountId = accounts[0]?.id ?? ''
  const otherAccountId = accounts[1]?.id ?? ''
  const statements = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status)
    values (${tenant.id}, ${accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported'),
           (${tenant.id}, ${otherAccountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported')
    returning id`
  const [member] = await sql<{ id: string }[]>`
    select id from finance_members where tenant_id = ${tenant.id} and user_id = ${owner.id}`
  return {
    tenant,
    token,
    userId: owner.id,
    accountId,
    otherAccountId,
    statementId: statements[0]?.id ?? '',
    otherStatementId: statements[1]?.id ?? '',
    memberId: member?.id ?? '',
  }
}

/**
 * Options for one synthetic line.
 */
interface LineOptions {
  postedOn?: string
  account?: 'main' | 'other'
  memberId?: string | null
  flags?: string[]
  amountMinor?: number
}

/**
 * Add one synthetic line.
 * @param h - The household.
 * @param text - The narration.
 * @param options - The date, account, person, flags and amount.
 * @returns The row id.
 */
async function addLine(h: Home, text: string, options: LineOptions = {}): Promise<string> {
  const isOther = options.account === 'other'
  const [row] = await sql<{ id: string }[]>`
    insert into finance_transactions (tenant_id, account_id, statement_id, member_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags)
    values (${h.tenant.id}, ${isOther ? h.otherAccountId : h.accountId}, ${isOther ? h.otherStatementId : h.statementId},
            ${options.memberId ?? null}, ${options.postedOn ?? '2026-01-05'}, ${text}, ${normaliseMerchant(text)},
            ${options.amountMinor ?? 123_456}, 'debit', ${randomUUID().replaceAll('-', '').repeat(2)}, ${options.flags ?? []}::text[])
    returning id`
  return row?.id ?? ''
}

/**
 * The path under a household's finance routes.
 * @param tenant - The household.
 * @param path - What follows `/finance`.
 * @returns The full path.
 */
function financePath(tenant: Tenant, path: string): string {
  return `/api/v1/tenants/${tenant.slug}/finance${path}`
}

/**
 * A read as the caller.
 * @param tenant - The household.
 * @param token - The caller's token.
 * @param path - What follows `/finance`.
 * @returns The response.
 */
function read(tenant: Tenant, token: string, path: string) {
  return request(app).get(financePath(tenant, path)).set('Authorization', `Bearer ${token}`)
}

/**
 * A write as the caller.
 * @param method - The HTTP method.
 * @param tenant - The household.
 * @param token - The caller's token.
 * @param path - What follows `/finance`.
 * @param body - The JSON body.
 * @returns The response.
 */
function write(
  method: 'post' | 'patch' | 'delete',
  tenant: Tenant,
  token: string,
  path: string,
  body: Record<string, unknown> = {}
) {
  return request(app)
    [method](financePath(tenant, path))
    .set('Authorization', `Bearer ${token}`)
    .send(body)
}

/**
 * The items of a list response.
 * @param response - The response.
 * @returns The transactions.
 */
function itemsOf(response: Response): FinanceTransactionView[] {
  return (response.body as Envelope<{ items: FinanceTransactionView[] }>).data.items
}

/**
 * The ids of a list response.
 * @param response - The response.
 * @returns The ids, in list order.
 */
function idsOf(response: Response): string[] {
  return itemsOf(response).map((item) => item.id)
}

/**
 * One category of the household by name.
 * @param h - The household.
 * @param name - The category's name.
 * @returns The category id.
 */
async function categoryId(h: Home, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    select id from finance_categories where tenant_id = ${h.tenant.id} and name = ${name}`
  return row?.id ?? ''
}

/**
 * A row's category source and category name.
 * @param id - The row.
 * @returns The name and source.
 */
async function stateOf(id: string): Promise<{ name: string | null; source: string | null }> {
  const [row] = await sql<{ name: string | null; source: string | null }[]>`
    select c.name, t.category_source as source
    from finance_transactions t left join finance_categories c on c.id = t.category_id
    where t.id = ${id}`
  return row ?? { name: null, source: null }
}

describe('GET /finance/transactions', () => {
  it('filters combine', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')
    const hit = await addLine(h, 'BIGBASKET ORDER', {
      postedOn: '2026-02-10',
      memberId: h.memberId,
      flags: ['refund'],
    })
    await sql`update finance_transactions set category_id = ${groceries}, category_source = 'user' where id = ${hit}`
    const wrongDate = await addLine(h, 'BIGBASKET ORDER', {
      postedOn: '2026-03-10',
      memberId: h.memberId,
      flags: ['refund'],
    })
    const wrongAccount = await addLine(h, 'BIGBASKET ORDER', {
      postedOn: '2026-02-10',
      account: 'other',
      memberId: h.memberId,
      flags: ['refund'],
    })
    const wrongMember = await addLine(h, 'BIGBASKET ORDER', {
      postedOn: '2026-02-10',
      flags: ['refund'],
    })
    const noFlag = await addLine(h, 'BIGBASKET ORDER', {
      postedOn: '2026-02-10',
      memberId: h.memberId,
    })
    for (const id of [wrongDate, wrongAccount, wrongMember, noFlag]) {
      await sql`update finance_transactions set category_id = ${groceries}, category_source = 'user' where id = ${id}`
    }
    const bare = await addLine(h, 'UNKNOWN SHOP', { postedOn: '2026-02-11' })

    const combined = await read(
      h.tenant,
      h.token,
      `/transactions?from=2026-02-01&to=2026-02-28&accountId=${h.accountId}&memberId=${h.memberId}&categoryId=${groceries}&flag=refund&q=bigbasket`
    )
    const uncategorised = await read(h.tenant, h.token, '/transactions?uncategorised=true')
    const categorised = await read(h.tenant, h.token, '/transactions?uncategorised=false')
    const either = await read(h.tenant, h.token, '/transactions?flag=refund,fee&limit=100')

    expect(combined.status).toBe(200)
    expect(idsOf(combined)).toEqual([hit])
    expect(idsOf(uncategorised)).toEqual([bare])
    expect(idsOf(categorised)).not.toContain(bare)
    expect(idsOf(categorised)).toHaveLength(5)
    expect(idsOf(either)).toHaveLength(4)
  })

  it('lists newest first and shows paise, never the fingerprint', async () => {
    const h = await home()
    const older = await addLine(h, 'SHOP A', { postedOn: '2026-01-01', amountMinor: 250_075 })
    const newer = await addLine(h, 'SHOP B', { postedOn: '2026-01-02' })

    const response = await read(h.tenant, h.token, '/transactions')

    expect(idsOf(response)).toEqual([newer, older])
    const row = itemsOf(response)[1]
    expect(row?.amountMinor).toBe(250_075)
    expect(row).not.toHaveProperty('fingerprint')
    expect(row).not.toHaveProperty('updatedByUserId')
  })

  it('q searches description case-insensitively', async () => {
    const h = await home()
    const hit = await addLine(h, 'UPI-Swiggy Order 123')
    await addLine(h, 'Zomato dinner')

    const lower = await read(h.tenant, h.token, '/transactions?q=swiggy')
    const upper = await read(h.tenant, h.token, '/transactions?q=SWIGGY%20ORDER')
    const wildcard = await read(h.tenant, h.token, '/transactions?q=%25')

    expect(idsOf(lower)).toEqual([hit])
    expect(idsOf(upper)).toEqual([hit])
    expect(idsOf(wildcard)).toEqual([])
  })

  it('leaves out the rows of a deleted account', async () => {
    const h = await home()
    const kept = await addLine(h, 'KEPT')
    await addLine(h, 'GONE', { account: 'other' })
    await sql`update finance_accounts set deleted_at = now() where id = ${h.otherAccountId}`

    const response = await read(h.tenant, h.token, '/transactions')

    expect(idsOf(response)).toEqual([kept])
  })

  it('refuses a malformed filter', async () => {
    const h = await home()

    const badDate = await read(h.tenant, h.token, '/transactions?from=yesterday')
    const badFlag = await read(h.tenant, h.token, '/transactions?flag=nope')
    const badId = await read(h.tenant, h.token, '/transactions?accountId=1')
    const conflict = await read(
      h.tenant,
      h.token,
      `/transactions?uncategorised=true&categoryId=${randomUUID()}`
    )
    const backwards = await read(h.tenant, h.token, '/transactions?from=2026-02-01&to=2026-01-01')

    for (const response of [badDate, badFlag, badId, conflict, backwards]) {
      expect(response.status).toBe(400)
    }
  })

  it('never shows another household its rows', async () => {
    const h = await home()
    const other = await home()
    await addLine(h, 'MINE')

    const response = await read(other.tenant, other.token, '/transactions')

    expect(idsOf(response)).toEqual([])
  })
})

describe('PATCH /finance/transactions/:id', () => {
  it('patch category sets source user', async () => {
    const h = await home()
    const id = await addLine(h, 'MYSTERY SHOP')
    const dining = await categoryId(h, 'Dining out')

    const response = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      categoryId: dining,
    })

    expect(response.status).toBe(200)
    const view = (response.body as Envelope<FinanceTransactionView>).data
    expect(view.categoryId).toBe(dining)
    expect(view.categorySource).toBe('user')
    expect(await stateOf(id)).toEqual({ name: 'Dining out', source: 'user' })
  })

  it('patch with createRule applies to matching rows', async () => {
    const h = await home()
    const target = await addLine(h, 'Chai Point Koramangala')
    const same = await addLine(h, 'CHAI POINT INDIRANAGAR')
    const protectedRow = await addLine(h, 'CHAI POINT HSR')
    const unrelated = await addLine(h, 'SOMETHING ELSE')
    const groceries = await categoryId(h, 'Groceries')
    const dining = await categoryId(h, 'Dining out')
    await write('patch', h.tenant, h.token, `/transactions/${protectedRow}`, {
      categoryId: groceries,
    })

    const response = await write('patch', h.tenant, h.token, `/transactions/${target}`, {
      categoryId: dining,
      createRule: { pattern: 'chai point' },
    })

    expect(response.status).toBe(200)
    expect(await stateOf(target)).toEqual({ name: 'Dining out', source: 'user' })
    expect(await stateOf(same)).toEqual({ name: 'Dining out', source: 'rule' })
    expect(await stateOf(protectedRow)).toEqual({ name: 'Groceries', source: 'user' })
    const untouched = await stateOf(unrelated)
    expect(untouched.source).not.toBe('rule')
    const rules = await read(h.tenant, h.token, '/rules')
    const saved = (rules.body as Envelope<FinanceRuleView[]>).data.find(
      (rule) => rule.pattern === 'CHAI POINT'
    )
    expect(saved).toMatchObject({ patternType: 'contains', source: 'user', categoryId: dining })
  })

  it('cannot set category from another household (404)', async () => {
    const h = await home()
    const other = await home()
    const id = await addLine(h, 'SHOP')
    const foreign = await categoryId(other, 'Groceries')

    const response = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      categoryId: foreign,
    })

    expect(response.status).toBe(404)
    const unchanged = await stateOf(id)
    expect(unchanged.name).toBeNull()
  })

  it('cannot set a person from another household or edit another household’s row (404)', async () => {
    const h = await home()
    const other = await home()
    const id = await addLine(h, 'SHOP')
    const foreignRow = await addLine(other, 'THEIRS')

    const foreignMember = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      memberId: other.memberId,
    })
    const foreignTransaction = await write(
      'patch',
      h.tenant,
      h.token,
      `/transactions/${foreignRow}`,
      { note: 'mine now' }
    )

    expect(foreignMember.status).toBe(404)
    expect(foreignTransaction.status).toBe(404)
  })

  it('sets and clears a person and a note, and audits only the field names', async () => {
    const h = await home()
    const id = await addLine(h, 'PRIVATE DESCRIPTION', { amountMinor: 987_654 })

    const set = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      memberId: h.memberId,
      note: 'Birthday gift for Mum',
    })
    const view = (set.body as Envelope<FinanceTransactionView>).data
    const audit = await sql<{ action: string; metadata: unknown }[]>`
      select action, metadata from audit_logs
      where tenant_id = ${h.tenant.id} and action = 'finance.transaction_updated'`
    const cleared = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      memberId: null,
      note: null,
    })

    expect(set.status).toBe(200)
    expect(view.memberId).toBe(h.memberId)
    expect(view.note).toBe('Birthday gift for Mum')
    expect(audit).toHaveLength(1)
    expect(audit[0]?.metadata).toEqual({ changed: ['memberId', 'note'], ruleCreated: false })
    expect(JSON.stringify(audit)).not.toContain('Birthday')
    const after = (cleared.body as Envelope<FinanceTransactionView>).data
    expect(after.memberId).toBeNull()
    expect(after.note).toBeNull()
    const [row] = await sql<{ by: string | null }[]>`
      select updated_by_user_id as by from finance_transactions where id = ${id}`
    expect(row?.by).toBe(h.userId)
  })

  it('a failure writing the person or note leaves the category and the audit log unchanged', async () => {
    const h = await home()
    const id = await addLine(h, 'MYSTERY SHOP')
    const dining = await categoryId(h, 'Dining out')
    vi.spyOn(FinanceTransactionRepository.prototype, 'updateEdit').mockRejectedValue(
      new Error('write failed')
    )

    const response = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      categoryId: dining,
      createRule: { pattern: 'mystery shop' },
      note: 'hello',
    })

    expect(response.status).toBe(500)
    const state = await stateOf(id)
    expect(state).toEqual({ name: null, source: null })
    const audits = await sql<{ action: string }[]>`
      select action from audit_logs where tenant_id = ${h.tenant.id} and action like 'finance.transaction_%'`
    expect(audits).toEqual([])
    const [rules] = await sql<{ n: number }[]>`
      select count(*)::int as n from finance_rules where tenant_id = ${h.tenant.id} and source = 'user'`
    expect(rules?.n).toBe(0)
  })

  it('lists only the fields that changed, and writes one audit row', async () => {
    const h = await home()
    const id = await addLine(h, 'MYSTERY SHOP')
    const dining = await categoryId(h, 'Dining out')
    await write('patch', h.tenant, h.token, `/transactions/${id}`, { categoryId: dining })

    const again = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      categoryId: dining,
      note: 'second',
    })

    expect(again.status).toBe(200)
    const audits = await sql<{ action: string; metadata: unknown }[]>`
      select action, metadata from audit_logs
      where tenant_id = ${h.tenant.id} and action like 'finance.transaction_%' order by occurred_at, id`
    expect(audits.map((row) => row.action)).toEqual([
      'finance.transaction_updated',
      'finance.transaction_updated',
    ])
    expect(audits[0]?.metadata).toEqual({ changed: ['categoryId'], ruleCreated: false })
    expect(audits[1]?.metadata).toEqual({ changed: ['note'], ruleCreated: false })
  })

  it('refuses an empty body, unknown fields, an unsafe or long note, and a rule without a category', async () => {
    const h = await home()
    const id = await addLine(h, 'SHOP')
    const bodies = [
      {},
      { amountMinor: 1 },
      { note: 'a‮b' },
      { note: 'x'.repeat(1001) },
      { createRule: { pattern: 'shop' } },
      { categoryId: 'not-an-id' },
    ]

    for (const body of bodies) {
      const response = await write('patch', h.tenant, h.token, `/transactions/${id}`, body)
      expect(response.status).toBe(400)
    }
  })

  it('notTransfer splits a pair, bars the line from pairing, frees its partner and decides categories again', async () => {
    const h = await home()
    const transfers = await categoryId(h, 'Transfers')
    const groceries = await categoryId(h, 'Groceries')
    const debit = await addLine(h, 'ZZQ OUTGOING LINE', { flags: ['transfer'] })
    const credit = await addLine(h, 'ZZQ INCOMING LINE', { account: 'other', flags: ['transfer'] })
    const group = randomUUID()
    await sql`update finance_transactions set transfer_group_id = ${group}, direction = 'credit',
      category_id = ${transfers}, category_source = 'rule' where id = ${credit}`
    await sql`update finance_transactions set transfer_group_id = ${group},
      category_id = ${groceries}, category_source = 'user' where id = ${debit}`

    const response = await write('patch', h.tenant, h.token, `/transactions/${credit}`, {
      notTransfer: true,
    })
    await matchTransfers(h.tenant.id)

    expect(response.status).toBe(200)
    const view = (response.body as Envelope<FinanceTransactionView>).data
    expect(view.notTransfer).toBe(true)
    expect(view.transferGroupId).toBeNull()
    const rows = await sql<
      {
        id: string
        group: string | null
        flags: string[]
        notTransfer: boolean
        category: string | null
      }[]
    >`select id, transfer_group_id as "group", flags, not_transfer as "notTransfer", category_id as category
      from finance_transactions where id in (${debit}, ${credit})`
    const byId = new Map(rows.map((row) => [row.id, row]))
    expect(byId.get(debit)).toMatchObject({
      group: null,
      flags: [],
      notTransfer: false,
      category: groceries,
    })
    expect(byId.get(credit)).toMatchObject({ group: null, flags: [], notTransfer: true })
    expect(byId.get(credit)?.category).not.toBe(transfers)
    const audit = await sql<{ metadata: unknown }[]>`
      select metadata from audit_logs
      where tenant_id = ${h.tenant.id} and action = 'finance.transaction_updated'`
    expect(audit.map((row) => row.metadata)).toEqual([
      { changed: ['notTransfer'], ruleCreated: false },
    ])
  })

  it('notTransfer on an unpaired card payment clears its flags, and a repeat changes nothing', async () => {
    const h = await home()
    const id = await addLine(h, 'IB BILLPAY DR-HDFCVI-123456', {
      flags: ['transfer', 'card_payment'],
    })

    const first = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      notTransfer: true,
    })
    await matchTransfers(h.tenant.id)
    const again = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      notTransfer: true,
    })

    expect(first.status).toBe(200)
    expect(again.status).toBe(200)
    const [row] = await sql<{ flags: string[]; notTransfer: boolean }[]>`
      select flags, not_transfer as "notTransfer" from finance_transactions where id = ${id}`
    expect(row).toEqual({ flags: [], notTransfer: true })
    const audit = await sql<{ id: string }[]>`
      select id from audit_logs
      where tenant_id = ${h.tenant.id} and action = 'finance.transaction_updated'`
    expect(audit).toHaveLength(1)
  })

  it('notTransfer leaves a card bill credit partner as a transfer that pairs with its real payment', async () => {
    const h = await home()
    const [card] = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
      values (${h.tenant.id}, 'hdfc', 'credit_card', 'Card', '9999') returning id`
    const [cardStatement] = await sql<{ id: string }[]>`
      insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status)
      values (${h.tenant.id}, ${card?.id ?? ''}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported')
      returning id`
    const debit = await addLine(h, 'ZZQ SHOP PURCHASE', {
      flags: ['transfer'],
      amountMinor: 50_000,
    })
    const [billCredit] = await sql<{ id: string }[]>`
      insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags)
      values (${h.tenant.id}, ${card?.id ?? ''}, ${cardStatement?.id ?? ''}, '2026-01-05', 'CREDIT CARD PAYMENT NETBANKING',
              ${normaliseMerchant('CREDIT CARD PAYMENT NETBANKING')}, 50000, 'credit', ${randomUUID().replaceAll('-', '').repeat(2)}, ${['transfer']}::text[])
      returning id`
    const group = randomUUID()
    await sql`update finance_transactions set transfer_group_id = ${group}
      where id in (${debit}, ${billCredit?.id ?? ''})`

    const response = await write('patch', h.tenant, h.token, `/transactions/${debit}`, {
      notTransfer: true,
    })

    expect(response.status).toBe(200)
    const [row] = await sql<{ group: string | null; flags: string[]; notTransfer: boolean }[]>`
      select transfer_group_id as "group", flags, not_transfer as "notTransfer"
      from finance_transactions where id = ${billCredit?.id ?? ''}`
    expect(row).toEqual({ group: null, flags: ['transfer'], notTransfer: false })

    const realPayment = await addLine(h, 'IB BILLPAY DR-HDFCVI-123456', { amountMinor: 50_000 })
    await matchTransfers(h.tenant.id, [realPayment])
    const paired = await sql<{ group: string | null }[]>`
      select transfer_group_id as "group" from finance_transactions
      where id in (${realPayment}, ${billCredit?.id ?? ''})`
    expect(paired[0]?.group).not.toBeNull()
    expect(paired[0]?.group).toBe(paired[1]?.group)
  })

  it('notTransfer on a line that is not a transfer changes nothing', async () => {
    const h = await home()
    const dining = await categoryId(h, 'Groceries')
    const id = await addLine(h, 'ZZQ CAFE')
    await sql`update finance_transactions set category_id = ${dining}, category_source = 'ai' where id = ${id}`

    const response = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
      notTransfer: true,
    })

    expect(response.status).toBe(200)
    const [row] = await sql<{ notTransfer: boolean; category: string | null }[]>`
      select not_transfer as "notTransfer", category_id as category
      from finance_transactions where id = ${id}`
    expect(row).toEqual({ notTransfer: false, category: dining })
    const audit = await sql<{ id: string }[]>`
      select id from audit_logs
      where tenant_id = ${h.tenant.id} and action = 'finance.transaction_updated'`
    expect(audit).toHaveLength(0)
  })

  it('refuses notTransfer other than true', async () => {
    const h = await home()
    const id = await addLine(h, 'ZZQ LINE', { flags: ['transfer'] })
    for (const value of [false, 'yes', null]) {
      const response = await write('patch', h.tenant, h.token, `/transactions/${id}`, {
        notTransfer: value,
      })
      expect(response.status).toBe(400)
    }
  })

  it('refuses a viewer', async () => {
    const h = await home()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: h.tenant.id,
      role: 'viewer',
    })
    const viewerToken = strongSessionToken(viewer)
    const id = await addLine(h, 'SHOP')

    const listed = await read(h.tenant, viewerToken, '/transactions')
    const patched = await write('patch', h.tenant, viewerToken, `/transactions/${id}`, {
      note: 'hello',
    })

    expect(listed.status).toBe(200)
    expect(patched.status).toBe(403)
  })
})

describe('GET /finance/settings', () => {
  it('says whether AI categorisation is on, which it is not without a key', async () => {
    const h = await home()

    const response = await read(h.tenant, h.token, '/settings')

    expect(response.status).toBe(200)
    expect((response.body as Envelope<unknown>).data).toMatchObject({
      aiCategorisationEnabled: false,
    })
  })
})

describe('categories', () => {
  it('lists the seeded categories and creates a spend category under a parent', async () => {
    const h = await home()
    const groceries = await categoryId(h, 'Groceries')

    const listed = await read(h.tenant, h.token, '/categories')
    const created = await write('post', h.tenant, h.token, '/categories', {
      name: 'Pet food',
      kind: 'spend',
      parentId: groceries,
    })

    const names = (listed.body as Envelope<FinanceCategoryView[]>).data.map((item) => item.name)
    expect(names).toContain('Groceries')
    expect(created.status).toBe(201)
    expect((created.body as Envelope<FinanceCategoryView>).data).toMatchObject({
      name: 'Pet food',
      kind: 'spend',
      parentId: groceries,
      isSystem: false,
    })
  })

  it('refuses a duplicate name (409), a transfer kind, and a parent from another household', async () => {
    const h = await home()
    const other = await home()

    const duplicate = await write('post', h.tenant, h.token, '/categories', {
      name: 'Groceries',
      kind: 'spend',
    })
    const transfer = await write('post', h.tenant, h.token, '/categories', {
      name: 'Moves',
      kind: 'transfer',
    })
    const foreignParent = await write('post', h.tenant, h.token, '/categories', {
      name: 'Orphan',
      kind: 'income',
      parentId: await categoryId(other, 'Groceries'),
    })

    expect(duplicate.status).toBe(409)
    expect(transfer.status).toBe(400)
    expect(foreignParent.status).toBe(400)
    expect(
      (foreignParent.body as Envelope<unknown>).errors,
      'the field the person fixes'
    ).toHaveProperty('parentId')
  })

  it('refuses a viewer', async () => {
    const h = await home()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: h.tenant.id,
      role: 'viewer',
    })

    const response = await write('post', h.tenant, strongSessionToken(viewer), '/categories', {
      name: 'Nope',
      kind: 'spend',
    })

    expect(response.status).toBe(403)
  })
})

describe('rules', () => {
  it('creates a rule that reads uncategorised and non-user rows, never a person’s choice', async () => {
    const h = await home()
    const fresh = await addLine(h, 'Blue Tokai Coffee')
    const byAi = await addLine(h, 'BLUE TOKAI HSR')
    const byPerson = await addLine(h, 'BLUE TOKAI INDIRANAGAR')
    const dining = await categoryId(h, 'Dining out')
    const shopping = await categoryId(h, 'Shopping')
    await sql`update finance_transactions set category_id = ${shopping}, category_source = 'ai' where id = ${byAi}`
    await sql`update finance_transactions set category_id = ${shopping}, category_source = 'user' where id = ${byPerson}`

    const response = await write('post', h.tenant, h.token, '/rules', {
      pattern: '  blue   tokai ',
      categoryId: dining,
    })

    expect(response.status).toBe(201)
    expect((response.body as Envelope<FinanceRuleView>).data).toMatchObject({
      pattern: 'BLUE TOKAI',
      patternType: 'contains',
      categoryId: dining,
      source: 'user',
    })
    expect(await stateOf(fresh)).toEqual({ name: 'Dining out', source: 'rule' })
    expect(await stateOf(byAi)).toEqual({ name: 'Dining out', source: 'rule' })
    expect(await stateOf(byPerson)).toEqual({ name: 'Shopping', source: 'user' })
  })

  it('accepts only the contains type, and checks the pattern and the category (a regular expression typed as text is read as plain text)', async () => {
    const h = await home()
    const other = await home()
    const dining = await categoryId(h, 'Dining out')

    const regexType = await write('post', h.tenant, h.token, '/rules', {
      pattern: 'abc',
      patternType: 'regex',
      categoryId: dining,
    })
    const empty = await write('post', h.tenant, h.token, '/rules', {
      pattern: '   ',
      categoryId: dining,
    })
    const foreign = await write('post', h.tenant, h.token, '/rules', {
      pattern: 'abc',
      categoryId: await categoryId(other, 'Groceries'),
    })
    const explicit = await write('post', h.tenant, h.token, '/rules', {
      pattern: 'abc',
      patternType: 'contains',
      categoryId: dining,
    })

    expect(regexType.status).toBe(400)
    expect(regexType.body).toHaveProperty('errors.patternType')
    expect(empty.status).toBe(400)
    expect(foreign.status).toBe(404)
    expect(explicit.status).toBe(201)
  })

  it('lists the rules in the order they are tried, a person’s first', async () => {
    const h = await home()
    await write('post', h.tenant, h.token, '/rules', {
      pattern: 'zzz',
      categoryId: await categoryId(h, 'Dining out'),
    })

    const response = await read(h.tenant, h.token, '/rules')

    const rules = (response.body as Envelope<FinanceRuleView[]>).data
    expect(rules[0]).toMatchObject({ pattern: 'ZZZ', source: 'user' })
    expect(rules.length).toBeGreaterThan(1)
    expect(rules[0]).not.toHaveProperty('createdByUserId')
  })

  it('delete removes the rule and decides its rows again without the AI', async () => {
    const h = await home()
    const row = await addLine(h, 'Blue Tokai Coffee')
    const dining = await categoryId(h, 'Dining out')
    const created = await write('post', h.tenant, h.token, '/rules', {
      pattern: 'blue tokai',
      categoryId: dining,
    })
    const ruleId = (created.body as Envelope<FinanceRuleView>).data.id
    expect(await stateOf(row)).toEqual({ name: 'Dining out', source: 'rule' })

    const removed = await write('delete', h.tenant, h.token, `/rules/${ruleId}`)
    const again = await write('delete', h.tenant, h.token, `/rules/${ruleId}`)

    expect(removed.status).toBe(200)
    expect(again.status).toBe(404)
    expect(await stateOf(row)).toEqual({ name: null, source: null })
    const [count] = await sql<{ n: number }[]>`
      select count(*)::int as n from finance_rules where id = ${ruleId}`
    expect(count?.n).toBe(0)
  })

  it('delete can remove a seed rule and another household’s rule is a 404', async () => {
    const h = await home()
    const other = await home()
    const [seedRule] = await sql<{ id: string }[]>`
      select id from finance_rules where tenant_id = ${h.tenant.id} and source = 'seed' limit 1`

    const foreign = await write('delete', other.tenant, other.token, `/rules/${seedRule?.id}`)
    const own = await write('delete', h.tenant, h.token, `/rules/${seedRule?.id}`)

    expect(foreign.status).toBe(404)
    expect(own.status).toBe(200)
  })

  it('refuses a viewer', async () => {
    const h = await home()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: h.tenant.id,
      role: 'viewer',
    })

    const response = await write('post', h.tenant, strongSessionToken(viewer), '/rules', {
      pattern: 'abc',
      categoryId: await categoryId(h, 'Dining out'),
    })

    expect(response.status).toBe(403)
  })
})
