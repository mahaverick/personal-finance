/**
 * @file The household summary API: spending leaves out transfers and card
 * payments and is reduced by refunds, income leaves out transfers and
 * refunds, the date range is inclusive (a financial year's 31 March and the
 * next one's 1 April land in different years), months group by posting
 * date, a soft-deleted account's rows count nowhere, every amount is a whole
 * number of paise, and the range is required.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import type { FinanceSummary } from '@/services/finance/summary.service'
import { matchTransfers } from '@/services/finance/transfer-matching.service'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const tenantIds: string[] = []

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A household with a savings account and a card, a statement for each, and the owner's person row.
 */
interface Home {
  tenant: Tenant
  token: string
  savingsId: string
  cardId: string
  savingsStatementId: string
  cardStatementId: string
  memberId: string
}

/**
 * A fresh household, its categories and people seeded by one read each.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Summary Home',
    slug: `summary-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  for (const path of ['categories', 'members']) {
    await request(app)
      .get(`/api/v1/tenants/${tenant.slug}/finance/${path}`)
      .set('Authorization', `Bearer ${token}`)
  }
  const accounts = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Joint Savings', '1234'),
           (${tenant.id}, 'hdfc', 'credit_card', 'Rewards Card', '2958')
    returning id`
  const savingsId = accounts[0]?.id ?? ''
  const cardId = accounts[1]?.id ?? ''
  const statements = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status)
    values (${tenant.id}, ${savingsId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported'),
           (${tenant.id}, ${cardId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported')
    returning id`
  const [member] = await sql<{ id: string }[]>`
    select id from finance_members where tenant_id = ${tenant.id} and user_id = ${owner.id}`
  return {
    tenant,
    token,
    savingsId,
    cardId,
    savingsStatementId: statements[0]?.id ?? '',
    cardStatementId: statements[1]?.id ?? '',
    memberId: member?.id ?? '',
  }
}

/**
 * Options for one synthetic line.
 */
interface LineOptions {
  postedOn?: string
  account?: 'savings' | 'card'
  direction?: 'debit' | 'credit'
  memberId?: string | null
  flags?: string[]
  category?: string | null
  isUserCategory?: boolean
}

/**
 * Add one synthetic line.
 * @param h - The household.
 * @param text - The narration.
 * @param amountMinor - The amount in paise.
 * @param options - The date, account, direction, person, flags, category name and whether a person chose it.
 */
async function addLine(
  h: Home,
  text: string,
  amountMinor: number,
  options: LineOptions = {}
): Promise<void> {
  const isCard = options.account === 'card'
  const categoryName = options.category ?? null
  const ruleSource = categoryName === null ? null : 'rule'
  const [category] =
    categoryName === null
      ? [undefined]
      : await sql<{ id: string }[]>`
          select id from finance_categories where tenant_id = ${h.tenant.id} and name = ${categoryName}`
  await sql`
    insert into finance_transactions (tenant_id, account_id, statement_id, member_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags, category_id, category_source)
    values (${h.tenant.id}, ${isCard ? h.cardId : h.savingsId}, ${isCard ? h.cardStatementId : h.savingsStatementId},
            ${options.memberId ?? null}, ${options.postedOn ?? '2026-01-05'}, ${text}, ${normaliseMerchant(text)},
            ${amountMinor}, ${options.direction ?? 'debit'}, ${randomUUID().replaceAll('-', '').repeat(2)},
            ${options.flags ?? []}::text[], ${category?.id ?? null},
            ${options.isUserCategory === true ? 'user' : ruleSource})`
}

/**
 * A seeded category's id.
 * @param h - The household.
 * @param name - The category's name.
 * @returns The id.
 */
async function categoryIdOf(h: Home, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    select id from finance_categories where tenant_id = ${h.tenant.id} and name = ${name}`
  if (!row) throw new Error(`expected the seeded category ${name}`)
  return row.id
}

/**
 * Read the summary for a range.
 * @param h - The household.
 * @param query - The query string, such as `from=2026-01-01&to=2026-01-31`.
 * @returns The response.
 */
function summary(h: Home, query: string) {
  return request(app)
    .get(`/api/v1/tenants/${h.tenant.slug}/finance/summary?${query}`)
    .set('Authorization', `Bearer ${h.token}`)
}

/**
 * The summary in a 200 response.
 * @param h - The household.
 * @param from - The first day.
 * @param to - The last day.
 * @returns The summary.
 */
async function summaryOf(h: Home, from: string, to: string): Promise<FinanceSummary> {
  const response = await summary(h, `from=${from}&to=${to}`)
  expect(response.status).toBe(200)
  return (response.body as { data: FinanceSummary }).data
}

describe('GET /finance/summary', () => {
  it('excludes transfers and card payments', async () => {
    const h = await home()
    await addLine(h, 'BIGBASKET ORDER', 250_000, { category: 'Groceries' })
    await addLine(h, 'SALARY ACME', 10_000_000, { direction: 'credit', category: 'Salary' })
    await addLine(h, 'NEFT TO OWN AXIS', 4_000_000, { flags: ['transfer'] })
    await addLine(h, 'NEFT FROM OWN AXIS', 4_000_000, { direction: 'credit', flags: ['transfer'] })
    await addLine(h, 'BILLPAY DR HDFC CARD', 7_265_000, { flags: ['transfer', 'card_payment'] })
    await addLine(h, 'CREDIT CARD PAYMENT', 7_265_000, {
      account: 'card',
      direction: 'credit',
      flags: ['transfer'],
    })
    await addLine(h, 'CARD BILL UNPAIRED', 100_000, { flags: ['card_payment'] })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(250_000)
    expect(result.incomeMinor).toBe(10_000_000)
    expect(result.savingsMinor).toBe(10_000_000 - 250_000)
    expect(result.byCategory).toEqual([
      { categoryId: await categoryIdOf(h, 'Groceries'), name: 'Groceries', amountMinor: 250_000 },
    ])
    expect(result.topMerchants).toEqual([
      { merchant: normaliseMerchant('BIGBASKET ORDER'), amountMinor: 250_000, count: 1 },
    ])
  })

  it('leaves an unpaired card bill credit out of income once matching has run', async () => {
    const h = await home()
    await addLine(h, 'SALARY ACME', 10_000_000, { direction: 'credit' })
    await addLine(h, 'PAYMENT RECEIVED THANK YOU', 7_265_000, {
      account: 'card',
      direction: 'credit',
    })

    await matchTransfers(h.tenant.id)
    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.incomeMinor).toBe(10_000_000)
    expect(result.byAccount.map((row) => row.accountId)).toEqual([h.savingsId])
  })

  it("takes a person's Transfers choice on a debit out of spending", async () => {
    const h = await home()
    await addLine(h, 'BIGBASKET ORDER', 250_000, { category: 'Groceries' })
    await addLine(h, 'NEFT TO MY OTHER BANK', 4_000_000, {
      category: 'Transfers',
      isUserCategory: true,
    })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(250_000)
    expect(result.incomeMinor).toBe(0)
    expect(result.byCategory.map((row) => row.name)).toEqual(['Groceries'])
    expect(result.topMerchants.map((row) => row.merchant)).toEqual([
      normaliseMerchant('BIGBASKET ORDER'),
    ])
  })

  it("keeps lines a person's Transfers rule caught out of spending", async () => {
    const h = await home()
    await addLine(h, 'BIGBASKET ORDER', 250_000, { category: 'Groceries' })
    await addLine(h, 'NEFT TO MY OTHER BANK', 4_000_000, { category: 'Transfers' })
    await addLine(h, 'NEFT FROM MY OTHER BANK', 1_000_000, {
      direction: 'credit',
      category: 'Transfers',
    })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(250_000)
    expect(result.incomeMinor).toBe(0)
    expect(result.byCategory.map((row) => row.name)).toEqual(['Groceries'])
  })

  it('counts a transfer-flagged debit as spending once a person picks a spend category', async () => {
    const h = await home()
    await addLine(h, 'UPI TO FOOD APP', 90_000, {
      flags: ['transfer'],
      category: 'Food delivery',
      isUserCategory: true,
    })
    await addLine(h, 'CARD BILL PAIRED', 70_000, {
      flags: ['transfer', 'card_payment'],
      category: 'Bills & utilities',
      isUserCategory: true,
    })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(160_000)
    expect(result.byCategory).toEqual([
      {
        categoryId: await categoryIdOf(h, 'Food delivery'),
        name: 'Food delivery',
        amountMinor: 90_000,
      },
      {
        categoryId: await categoryIdOf(h, 'Bills & utilities'),
        name: 'Bills & utilities',
        amountMinor: 70_000,
      },
    ])
  })

  it('counts a transfer-flagged credit as income once a person picks an income category', async () => {
    const h = await home()
    await addLine(h, 'NEFT FROM CLIENT', 500_000, {
      direction: 'credit',
      flags: ['transfer'],
      category: 'Other income',
      isUserCategory: true,
    })
    await addLine(h, 'SHOP REFUND', 20_000, {
      direction: 'credit',
      flags: ['refund'],
      category: 'Shopping',
      isUserCategory: true,
    })
    await addLine(h, 'SHOP CASHBACK', 5000, {
      direction: 'credit',
      flags: ['transfer'],
      category: 'Shopping',
      isUserCategory: true,
    })
    await addLine(h, 'SHOP ORDER', 100_000, { category: 'Shopping' })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.incomeMinor).toBe(500_000)
    expect(result.spendMinor).toBe(80_000)
  })

  it('keeps the flag rule for lines no person categorised, and never shows a transfer-kind bar', async () => {
    const h = await home()
    await addLine(h, 'NEFT TO OWN AXIS', 4_000_000, { flags: ['transfer'], category: 'Transfers' })
    await addLine(h, 'NEFT FROM OWN AXIS', 4_000_000, {
      direction: 'credit',
      flags: ['transfer'],
      category: 'Transfers',
    })
    await addLine(h, 'ZOMATO ORDER', 30_000, { category: 'Food delivery' })
    await addLine(h, 'MOVED BY HAND', 10_000, { category: 'Transfers', isUserCategory: true })
    await addLine(h, 'FEE MOVED BY HAND', 2000, {
      flags: ['fee'],
      category: 'Transfers',
      isUserCategory: true,
    })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(30_000)
    expect(result.incomeMinor).toBe(0)
    expect(result.interestAndFeesMinor).toBe(0)
    expect(result.byCategory.map((row) => row.name)).toEqual(['Food delivery'])
  })

  it('counts a BillPay to a utility biller as spending once matching has run', async () => {
    const h = await home()
    await addLine(h, 'IBBILLPAYDR-BESCOM-1234567890', 240_000)
    await addLine(h, 'IBBILLPAYDR-HDFCVI-400000XXXXXX0000', 900_000)

    await matchTransfers(h.tenant.id)
    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(240_000)
  })

  it('refund reduces spend', async () => {
    const h = await home()
    await addLine(h, 'AMAZON ORDER', 500_000, { account: 'card', category: 'Shopping' })
    await addLine(h, 'AMAZON ORDER', 120_000, {
      account: 'card',
      direction: 'credit',
      flags: ['refund'],
      category: 'Shopping',
    })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(380_000)
    expect(result.incomeMinor).toBe(0)
    expect(result.byCategory).toEqual([
      { categoryId: await categoryIdOf(h, 'Shopping'), name: 'Shopping', amountMinor: 380_000 },
    ])
    expect(result.byAccount).toEqual([
      {
        accountId: h.cardId,
        name: 'Rewards Card',
        kind: 'credit_card',
        spendMinor: 380_000,
        incomeMinor: 0,
      },
    ])
  })

  it('FY preset boundaries', async () => {
    const h = await home()
    await addLine(h, 'LAST FY FINAL DAY', 31_000, { postedOn: '2026-03-31' })
    await addLine(h, 'THIS FY FIRST DAY', 1000, { postedOn: '2026-04-01' })
    await addLine(h, 'LAST FY FIRST DAY', 400, { postedOn: '2025-04-01' })
    await addLine(h, 'BEFORE LAST FY', 99, { postedOn: '2025-03-31' })

    const lastFy = await summaryOf(h, '2025-04-01', '2026-03-31')
    const thisFy = await summaryOf(h, '2026-04-01', '2027-03-31')

    expect(lastFy.spendMinor).toBe(31_400)
    expect(thisFy.spendMinor).toBe(1000)
  })

  it('byMonth groups by postedOn', async () => {
    const h = await home()
    await addLine(h, 'JAN SHOP', 10_000, { postedOn: '2026-01-31' })
    await addLine(h, 'FEB SHOP', 20_000, { postedOn: '2026-02-01' })
    await addLine(h, 'FEB SALARY', 900_000, { postedOn: '2026-02-28', direction: 'credit' })
    await addLine(h, 'MAR SHOP', 30_000, { postedOn: '2026-03-15' })

    const result = await summaryOf(h, '2026-01-01', '2026-03-31')

    expect(result.byMonth).toEqual([
      { month: '2026-01', spendMinor: 10_000, incomeMinor: 0 },
      { month: '2026-02', spendMinor: 20_000, incomeMinor: 900_000 },
      { month: '2026-03', spendMinor: 30_000, incomeMinor: 0 },
    ])
  })

  it('splits by person, a joint line under a null person, and totals interest and fees', async () => {
    const h = await home()
    await addLine(h, 'ASHA LUNCH', 40_000, { memberId: h.memberId, account: 'card' })
    await addLine(h, 'JOINT RENT', 2_500_000)
    await addLine(h, 'FINANCE CHARGES', 360_000, {
      account: 'card',
      flags: ['interest'],
      category: 'Interest, fees & GST',
    })
    await addLine(h, 'LATE FEE', 60_000, { account: 'card', flags: ['fee'] })

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.interestAndFeesMinor).toBe(420_000)
    expect(result.spendMinor).toBe(40_000 + 2_500_000 + 360_000 + 60_000)
    expect(result.byMember).toEqual(
      expect.arrayContaining([
        { memberId: h.memberId, name: 'Asha Rao', spendMinor: 40_000, incomeMinor: 0 },
        { memberId: null, name: null, spendMinor: 2_920_000, incomeMinor: 0 },
      ])
    )
    expect(result.byMember).toHaveLength(2)
    expect(result.byCategory.reduce((total, row) => total + row.amountMinor, 0)).toBe(
      result.spendMinor
    )
    expect(result.byCategory).toContainEqual({
      categoryId: null,
      name: null,
      amountMinor: 40_000 + 2_500_000 + 60_000,
    })
  })

  it("leaves a soft-deleted account's lines out of every figure", async () => {
    const h = await home()
    await addLine(h, 'SAVINGS SHOP', 10_000)
    await addLine(h, 'CARD SHOP', 70_000, { account: 'card', category: 'Shopping' })
    await addLine(h, 'CARD REFUND', 5000, { account: 'card', direction: 'credit' })
    await sql`update finance_accounts set deleted_at = now() where id = ${h.cardId}`

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.spendMinor).toBe(10_000)
    expect(result.incomeMinor).toBe(0)
    expect(result.byAccount.map((row) => row.accountId)).toEqual([h.savingsId])
    expect(result.byCategory).toEqual([{ categoryId: null, name: null, amountMinor: 10_000 }])
    expect(result.topMerchants.map((row) => row.merchant)).toEqual([
      normaliseMerchant('SAVINGS SHOP'),
    ])
  })

  it('answers whole-number paise and empty breakdowns for a range with no lines', async () => {
    const h = await home()
    await addLine(h, 'BIG PURCHASE', 900_719_925_474)

    const busy = await summaryOf(h, '2026-01-01', '2026-01-31')
    const empty = await summaryOf(h, '2027-01-01', '2027-01-31')

    expect(typeof busy.spendMinor).toBe('number')
    expect(busy.spendMinor).toBe(900_719_925_474)
    expect(typeof busy.byMonth[0]?.spendMinor).toBe('number')
    expect(typeof busy.topMerchants[0]?.count).toBe('number')
    expect(empty).toEqual({
      incomeMinor: 0,
      spendMinor: 0,
      savingsMinor: 0,
      interestAndFeesMinor: 0,
      byCategory: [],
      byMember: [],
      byAccount: [],
      byMonth: [],
      topMerchants: [],
    })
  })

  it('orders the top merchants by amount and counts their purchases', async () => {
    const h = await home()
    await addLine(h, 'SWIGGY', 30_000)
    await addLine(h, 'SWIGGY', 20_000)
    await addLine(h, 'ZOMATO', 60_000)
    await addLine(h, 'UBER', 10_000)

    const result = await summaryOf(h, '2026-01-01', '2026-01-31')

    expect(result.topMerchants).toEqual([
      { merchant: 'ZOMATO', amountMinor: 60_000, count: 1 },
      { merchant: 'SWIGGY', amountMinor: 50_000, count: 2 },
      { merchant: 'UBER', amountMinor: 10_000, count: 1 },
    ])
  })

  it('refuses a missing or reversed range with a field error', async () => {
    const h = await home()

    const missing = await summary(h, 'from=2026-01-01')
    const reversed = await summary(h, 'from=2026-02-01&to=2026-01-01')
    const malformed = await summary(h, 'from=2026-13-01&to=2026-12-31')

    expect(missing.status).toBe(400)
    expect(Object.keys((missing.body as { errors: Record<string, string[]> }).errors)).toEqual([
      'to',
    ])
    expect(reversed.status).toBe(400)
    expect(Object.keys((reversed.body as { errors: Record<string, string[]> }).errors)).toEqual([
      'to',
    ])
    expect(malformed.status).toBe(400)
  })

  it("answers another household's 404 to a person outside it", async () => {
    const h = await home()
    const stranger = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })

    const response = await request(app)
      .get(`/api/v1/tenants/${h.tenant.slug}/finance/summary?from=2026-01-01&to=2026-01-31`)
      .set('Authorization', `Bearer ${strongSessionToken(stranger)}`)

    expect(response.status).toBe(404)
  })
})
