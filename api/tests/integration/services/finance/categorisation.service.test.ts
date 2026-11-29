/**
 * @file Categorisation against the real database with synthetic lines and the
 * AI categoriser stubbed: the seed runs once per household, the seed rules
 * name the sample merchants' categories, transfers and fees resolve without a
 * rule, a person's choice and a user rule outrank everything, and the AI
 * fallback is batched, thresholded and sent merchants only.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { DEFAULT_CATEGORIES } from '@/data/finance-default-categories'
import { DEFAULT_RULES } from '@/data/finance-default-rules'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'
import { truncateAuditLogs } from '../../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'

const ai = vi.hoisted(() => ({ suggest: vi.fn(), cap: 200 }))

vi.mock('@/configs/env.config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configs/env.config')>()
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), FINANCE_AI_MAX_MERCHANTS_PER_PASS: ai.cap }),
  }
})

vi.mock('@/services/finance/ai-categoriser.service', () => ({ suggestCategories: ai.suggest }))

const { categoriseTransactions, ensureFinanceSeeded, recategorise } =
  await import('@/services/finance/categorisation.service')

const tenantRepository = new TenantRepository()
const tenantIds: string[] = []

beforeEach(() => {
  ai.suggest.mockReset()
  ai.suggest.mockResolvedValue([])
  ai.cap = 200
})

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A household and its owner.
 */
interface Home {
  tenantId: string
  userId: string
  accountId: string
  statementId: string
}

/**
 * A fresh household with one account and one statement.
 * @returns The household.
 */
async function homeOf(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Category Home',
    slug: `cat-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Main', '1234') returning id`
  const [statement] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status)
    values (${tenant.id}, ${account?.id ?? ''}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported')
    returning id`
  return {
    tenantId: tenant.id,
    userId: owner.id,
    accountId: account?.id ?? '',
    statementId: statement?.id ?? '',
  }
}

/**
 * Add one synthetic line.
 * @param home - The household.
 * @param text - The narration.
 * @param extra - Flags, and the direction when not a debit.
 * @param extra.flags - Flags to set.
 * @param extra.direction - Which way the money moved.
 * @returns The row id.
 */
async function addLine(
  home: Home,
  text: string,
  extra: { flags?: string[]; direction?: 'debit' | 'credit' } = {}
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags)
    values (${home.tenantId}, ${home.accountId}, ${home.statementId}, '2026-01-05', ${text}, ${normaliseMerchant(text)},
            123456, ${extra.direction ?? 'debit'}, ${randomUUID().replaceAll('-', '').repeat(2)}, ${extra.flags ?? []}::text[])
    returning id`
  return row?.id ?? ''
}

/**
 * A row's category name and source.
 * @param id - The row.
 * @returns The category name (null when none) and the source.
 */
async function categoryOf(id: string): Promise<{ name: string | null; source: string | null }> {
  const [row] = await sql<{ name: string | null; source: string | null }[]>`
    select c.name, t.category_source as source
    from finance_transactions t left join finance_categories c on c.id = t.category_id
    where t.id = ${id}`
  return row ?? { name: null, source: null }
}

/**
 * A row's category name.
 * @param id - The row.
 * @returns The name, or null when it has none.
 */
async function nameOf(id: string): Promise<string | null> {
  const state = await categoryOf(id)
  return state.name
}

/**
 * Who set a row's category.
 * @param id - The row.
 * @returns The source, or null when it has no category.
 */
async function sourceOf(id: string): Promise<string | null> {
  const state = await categoryOf(id)
  return state.source
}

/**
 * The id of a category of the household.
 * @param tenantId - The household.
 * @param name - The category's name.
 * @returns The id.
 */
async function categoryId(tenantId: string, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    select id from finance_categories where tenant_id = ${tenantId} and name = ${name}`
  return row?.id ?? ''
}

describe('seeding', () => {
  it('seed creates categories and rules once', async () => {
    const home = await homeOf()
    await Promise.all([
      ensureFinanceSeeded(home.tenantId),
      ensureFinanceSeeded(home.tenantId),
      ensureFinanceSeeded(home.tenantId),
    ])
    await ensureFinanceSeeded(home.tenantId)
    const [counts] = await sql<{ categories: number; rules: number; seedRules: number }[]>`
      select (select count(*)::int from finance_categories where tenant_id = ${home.tenantId}) as categories,
             (select count(*)::int from finance_rules where tenant_id = ${home.tenantId}) as rules,
             (select count(*)::int from finance_rules where tenant_id = ${home.tenantId} and source = 'seed') as "seedRules"`
    expect(counts?.categories).toBe(DEFAULT_CATEGORIES.length)
    expect(counts?.rules).toBe(DEFAULT_RULES.length)
    expect(counts?.seedRules).toBe(DEFAULT_RULES.length)
  })

  it('seeds each household on its own', async () => {
    const first = await homeOf()
    const second = await homeOf()
    await ensureFinanceSeeded(first.tenantId)
    const [row] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_categories where tenant_id = ${second.tenantId}`
    expect(row?.count).toBe(0)
  })
})

describe('categoriseTransactions by rule', () => {
  it('Swiggy LimitedBangalore → Food delivery', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'Swiggy LimitedBangalore')
    const result = await categoriseTransactions(home.tenantId, [id])
    expect(await categoryOf(id)).toEqual({ name: 'Food delivery', source: 'rule' })
    expect(result).toEqual({ byRule: 1, byAi: 0, left: 0 })
  })

  it('PPR000000000001_EMI_05-01-2026_TEST HOLDER → Loan EMI', async () => {
    // Passes because merchant normalisation turns underscores into spaces.
    const home = await homeOf()
    const id = await addLine(home, 'PPR000000000001_EMI_05-01-2026_TEST HOLDER')
    await categoriseTransactions(home.tenantId, [id])
    expect(await nameOf(id)).toBe('Loan EMI')
  })

  it('EC RENTBAKU AZN → Travel', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'EC RENTBAKU AZN')
    await categoriseTransactions(home.tenantId, [id])
    expect(await nameOf(id)).toBe('Travel')
  })

  it('HINDUSTAN PETROLEUM → Fuel', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'HINDUSTAN PETROLEUM')
    await categoriseTransactions(home.tenantId, [id])
    expect(await nameOf(id)).toBe('Fuel')
  })

  it('transfer row → Transfers', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'SWIGGY transfer to self', { flags: ['transfer'] })
    await categoriseTransactions(home.tenantId, [id])
    expect(await categoryOf(id)).toEqual({ name: 'Transfers', source: 'rule' })
  })

  it('puts fee and interest lines in Interest, fees & GST', async () => {
    const home = await homeOf()
    const fee = await addLine(home, 'ANNUAL MEMBERSHIP', { flags: ['fee'] })
    const interest = await addLine(home, 'Whatever it says', { flags: ['interest'] })
    await categoriseTransactions(home.tenantId, [fee, interest])
    expect(await nameOf(fee)).toBe('Interest, fees & GST')
    expect(await nameOf(interest)).toBe('Interest, fees & GST')
  })

  it('moves a row that lost its transfer flag out of Transfers', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'SWIGGY ORDER', { flags: ['transfer'] })
    await categoriseTransactions(home.tenantId, [id])
    await sql`update finance_transactions set flags = '{}' where id = ${id}`
    await categoriseTransactions(home.tenantId)
    expect(await nameOf(id)).toBe('Food delivery')
  })

  it('moves a spend row that gained a transfer flag into Transfers', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'SWIGGY ORDER')
    await categoriseTransactions(home.tenantId, [id])
    await sql`update finance_transactions set flags = array['transfer'] where id = ${id}`
    await categoriseTransactions(home.tenantId)
    expect(await nameOf(id)).toBe('Transfers')
  })

  it('user override survives re-run', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'SWIGGY ORDER')
    await categoriseTransactions(home.tenantId, [id])
    await recategorise(
      { userId: home.userId },
      home.tenantId,
      id,
      await categoryId(home.tenantId, 'Dining out')
    )
    await categoriseTransactions(home.tenantId)
    await categoriseTransactions(home.tenantId, [id])
    expect(await categoryOf(id)).toEqual({ name: 'Dining out', source: 'user' })
  })

  it('keeps a user override even on a transfer-flagged row', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'FRIEND PAYMENT', { flags: ['transfer'] })
    await categoriseTransactions(home.tenantId, [id])
    await recategorise(
      { userId: home.userId },
      home.tenantId,
      id,
      await categoryId(home.tenantId, 'Groceries')
    )
    await categoriseTransactions(home.tenantId)
    expect(await nameOf(id)).toBe('Groceries')
  })

  it('user rule beats seed rule', async () => {
    const home = await homeOf()
    const first = await addLine(home, 'SWIGGY ORDER ONE')
    const second = await addLine(home, 'SWIGGY ORDER TWO')
    await categoriseTransactions(home.tenantId, [first, second])
    await recategorise(
      { userId: home.userId },
      home.tenantId,
      first,
      await categoryId(home.tenantId, 'Groceries'),
      { createRule: { pattern: 'swiggy' } }
    )
    expect(await categoryOf(first)).toEqual({ name: 'Groceries', source: 'user' })
    expect(await categoryOf(second)).toEqual({ name: 'Groceries', source: 'rule' })
    const later = await addLine(home, 'SWIGGY ORDER THREE')
    await categoriseTransactions(home.tenantId, [later])
    expect(await nameOf(later)).toBe('Groceries')
  })

  it('does not call the AI for a recategorise with a new rule', async () => {
    const home = await homeOf()
    const known = await addLine(home, 'SWIGGY ORDER')
    const unknown = await addLine(home, 'A SHOP NOBODY KNOWS')
    await categoriseTransactions(home.tenantId, [known])
    ai.suggest.mockClear()
    await recategorise(
      { userId: home.userId },
      home.tenantId,
      known,
      await categoryId(home.tenantId, 'Groceries'),
      { createRule: { pattern: 'SWIGGY' } }
    )
    expect(ai.suggest).not.toHaveBeenCalled()
    expect(await nameOf(unknown)).toBeNull()
  })

  it('audits a recategorise without the description or amount', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'SECRET SHOP NAME')
    await categoriseTransactions(home.tenantId, [id])
    await recategorise(
      { userId: home.userId },
      home.tenantId,
      id,
      await categoryId(home.tenantId, 'Shopping')
    )
    const rows = await sql<{ action: string; metadata: unknown }[]>`
      select action, metadata from audit_logs where tenant_id = ${home.tenantId} and action = 'finance.transaction_recategorised'`
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows[0]?.metadata)).not.toMatch(/SECRET|123456/)
  })

  it('refuses a category of another household', async () => {
    const home = await homeOf()
    const other = await homeOf()
    const id = await addLine(home, 'SWIGGY ORDER')
    await ensureFinanceSeeded(other.tenantId)
    await expect(
      recategorise(
        { userId: home.userId },
        home.tenantId,
        id,
        await categoryId(other.tenantId, 'Groceries')
      )
    ).rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('categoriseTransactions by AI', () => {
  it('applies a confident answer with source ai', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE 12 MG ROAD')
    ai.suggest.mockResolvedValue([
      {
        merchant: normaliseMerchant('CORNER CAFE 12 MG ROAD'),
        category: 'Dining out',
        confidence: 0.9,
      },
    ])
    const result = await categoriseTransactions(home.tenantId, [id])
    expect(await categoryOf(id)).toEqual({ name: 'Dining out', source: 'ai' })
    expect(result).toEqual({ byRule: 0, byAi: 1, left: 0 })
  })

  it('AI result below 0.7 ignored', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.69 },
    ])
    const result = await categoriseTransactions(home.tenantId, [id])
    expect(await nameOf(id)).toBeNull()
    expect(result).toEqual({ byRule: 0, byAi: 0, left: 1 })
  })

  it('applies an answer at exactly 0.7', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.7 },
    ])
    await categoriseTransactions(home.tenantId, [id])
    expect(await nameOf(id)).toBe('Dining out')
  })

  it('AI unknown category ignored', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Pirate Gold', confidence: 0.99 },
    ])
    await categoriseTransactions(home.tenantId, [id])
    expect(await nameOf(id)).toBeNull()
  })

  it('never lets the AI choose Transfers', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Transfers', confidence: 0.99 },
    ])
    await categoriseTransactions(home.tenantId, [id])
    expect(await nameOf(id)).toBeNull()
  })

  it('sends distinct merchants and category names only, 50 to a call', async () => {
    const home = await homeOf()
    const ids: string[] = []
    for (let n = 0; n < 120; n += 1)
      ids.push(
        await addLine(home, `LONELY SHOP ${String.fromCodePoint(65 + (n % 26))}${String(n)}X`)
      )
    ids.push(await addLine(home, 'LONELY SHOP A0X'))
    await categoriseTransactions(home.tenantId, ids)
    const sizes = ai.suggest.mock.calls.map((call) => (call[0] as string[]).length)
    expect(sizes).toEqual([50, 50, 20])
    const merchants = ai.suggest.mock.calls.flatMap((call) => call[0] as string[])
    expect(new Set(merchants).size).toBe(120)
    for (const call of ai.suggest.mock.calls) {
      expect(call).toHaveLength(2)
      expect(call[1]).not.toContain('Transfers')
      expect(call[1]).toContain('Dining out')
    }
    expect(JSON.stringify(ai.suggest.mock.calls)).not.toMatch(/123456|2026-01/)
  })

  it('never sends a merchant that looks like a payment to a person', async () => {
    const home = await homeOf()
    const person = await addLine(
      home,
      'UPI-MEERA K NAIR-meera@okaxis-UTIB0001234-512345678901-RENT SHARE'
    )
    const imps = await addLine(home, 'IMPS-612345678901-ANAND PRAKASH-SBIN0001234-XXXXXXXX5678')
    const shop = await addLine(home, 'UPI-CORNER BAKERY-q1@ybl-YESB0001234-512345678901-UPI')
    await categoriseTransactions(home.tenantId, [person, imps, shop])

    const sent = JSON.stringify(ai.suggest.mock.calls)
    expect(sent).not.toMatch(/MEERA|NAIR|RENT SHARE|ANAND|PRAKASH/)
    expect(ai.suggest.mock.calls.flatMap((call) => call[0] as string[])).toEqual([
      normaliseMerchant('UPI-CORNER BAKERY-q1@ybl-YESB0001234-512345678901-UPI'),
    ])
    expect(await nameOf(person)).toBeNull()
    expect(await nameOf(imps)).toBeNull()
  })

  it('keeps the rule results when the AI call fails', async () => {
    const home = await homeOf()
    const known = await addLine(home, 'SWIGGY ORDER')
    const unknown = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockRejectedValue(new Error('provider down'))
    const result = await categoriseTransactions(home.tenantId, [known, unknown])
    expect(await nameOf(known)).toBe('Food delivery')
    expect(await nameOf(unknown)).toBeNull()
    expect(result).toEqual({ byRule: 1, byAi: 0, left: 1 })
  })

  it('does not ask the AI again about a row it already decided', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.9 },
    ])
    await categoriseTransactions(home.tenantId, [id])
    ai.suggest.mockClear()
    await categoriseTransactions(home.tenantId)
    expect(ai.suggest).not.toHaveBeenCalled()
    expect(await sourceOf(id)).toBe('ai')
  })

  it('leaves another household untouched', async () => {
    const home = await homeOf()
    const other = await homeOf()
    const mine = await addLine(home, 'SWIGGY ORDER')
    const theirs = await addLine(other, 'SWIGGY ORDER')
    await categoriseTransactions(home.tenantId)
    expect(await nameOf(mine)).toBe('Food delivery')
    expect(await nameOf(theirs)).toBeNull()
  })
})

describe('AI cost bounds', () => {
  it('asks about no more merchants than the per-pass ceiling', async () => {
    const home = await homeOf()
    const ids: string[] = []
    for (let n = 0; n < 120; n += 1) ids.push(await addLine(home, `LONELY SHOP Q${String(n)}X`))
    ai.cap = 60
    const result = await categoriseTransactions(home.tenantId, ids)
    expect(ai.suggest.mock.calls.map((call) => (call[0] as string[]).length)).toEqual([50, 10])
    expect(result.left).toBe(120)
  })

  it('does not ask again about a merchant the AI declined', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.3 },
    ])
    await categoriseTransactions(home.tenantId, [id])
    expect(ai.suggest).toHaveBeenCalledOnce()
    ai.suggest.mockClear()
    const result = await categoriseTransactions(home.tenantId)
    expect(ai.suggest).not.toHaveBeenCalled()
    expect(result.left).toBe(1)
  })

  it('does not ask again about a merchant the AI left out of its answer', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    await categoriseTransactions(home.tenantId, [id])
    ai.suggest.mockClear()
    await categoriseTransactions(home.tenantId)
    expect(ai.suggest).not.toHaveBeenCalled()
  })

  it('asks again once a declined merchant is 30 days old', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    await categoriseTransactions(home.tenantId, [id])
    await sql`update finance_ai_decisions set decided_at = now() - interval '31 days' where tenant_id = ${home.tenantId}`
    ai.suggest.mockClear()
    await categoriseTransactions(home.tenantId)
    expect(ai.suggest).toHaveBeenCalledOnce()
  })

  it('applies a remembered answer to a later line without asking', async () => {
    const home = await homeOf()
    const first = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.9 },
    ])
    await categoriseTransactions(home.tenantId, [first])
    ai.suggest.mockClear()
    const second = await addLine(home, 'CORNER CAFE')
    const result = await categoriseTransactions(home.tenantId, [second])
    expect(ai.suggest).not.toHaveBeenCalled()
    expect(await categoryOf(second)).toEqual({ name: 'Dining out', source: 'ai' })
    expect(result.byAi).toBe(1)
  })

  it('never asks when told not to, but still applies a remembered answer', async () => {
    const home = await homeOf()
    const first = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.9 },
    ])
    await categoriseTransactions(home.tenantId, [first])
    ai.suggest.mockClear()
    const known = await addLine(home, 'CORNER CAFE')
    const unknown = await addLine(home, 'NEW SHOP NOBODY KNOWS')
    await categoriseTransactions(home.tenantId, undefined, { useAi: false })
    expect(ai.suggest).not.toHaveBeenCalled()
    expect(await nameOf(known)).toBe('Dining out')
    expect(await nameOf(unknown)).toBeNull()
  })

  it('keeps one household decisions from another', async () => {
    const home = await homeOf()
    const other = await homeOf()
    const id = await addLine(home, 'CORNER CAFE')
    ai.suggest.mockResolvedValue([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.9 },
    ])
    await categoriseTransactions(home.tenantId, [id])
    ai.suggest.mockClear()
    const theirs = await addLine(other, 'CORNER CAFE')
    await categoriseTransactions(other.tenantId, [theirs])
    expect(ai.suggest).toHaveBeenCalledOnce()
  })
})

describe('recategorise authorisation and patterns', () => {
  it('refuses a stranger before seeding anything', async () => {
    const home = await homeOf()
    const stranger = await createTrackedUser()
    const id = await addLine(home, 'SWIGGY ORDER')
    await expect(
      recategorise({ userId: stranger.id }, home.tenantId, id, 'whatever')
    ).rejects.toMatchObject({ statusCode: 404 })
    const [row] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_categories where tenant_id = ${home.tenantId}`
    expect(row?.count).toBe(0)
  })

  it('refuses an over-long rule pattern with a field error', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'SWIGGY ORDER')
    await expect(
      recategorise(
        { userId: home.userId },
        home.tenantId,
        id,
        await (async () => {
          await ensureFinanceSeeded(home.tenantId)
          return categoryId(home.tenantId, 'Groceries')
        })(),
        { createRule: { pattern: 'x'.repeat(101) } }
      )
    ).rejects.toMatchObject({ statusCode: 400, errors: { pattern: expect.any(Array) as string[] } })
  })

  it('stores a contains rule the way a merchant is stored', async () => {
    const home = await homeOf()
    const id = await addLine(home, 'SWIGGY ORDER')
    await ensureFinanceSeeded(home.tenantId)
    await recategorise(
      { userId: home.userId },
      home.tenantId,
      id,
      await categoryId(home.tenantId, 'Groceries'),
      { createRule: { pattern: 'Swiggy (Order)' } }
    )
    const [row] = await sql<{ pattern: string }[]>`
      select pattern from finance_rules where tenant_id = ${home.tenantId} and source = 'user'`
    expect(row?.pattern).toBe('SWIGGY (ORDER)')
  })

  it('matches a rule typed with extra spaces and mixed case', async () => {
    const home = await homeOf()
    const first = await addLine(home, 'SWIGGY ORDER ONE')
    await ensureFinanceSeeded(home.tenantId)
    await recategorise(
      { userId: home.userId },
      home.tenantId,
      first,
      await categoryId(home.tenantId, 'Groceries'),
      { createRule: { pattern: 'Swiggy  Order' } }
    )
    const later = await addLine(home, 'SWIGGY ORDER TWO')
    await categoriseTransactions(home.tenantId, [later])
    expect(await categoryOf(later)).toEqual({ name: 'Groceries', source: 'rule' })
  })
})
