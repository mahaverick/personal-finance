/**
 * @file The forecast against the real database: each savings account starts
 * from its last known balance, confirmed items already seen in the lines are
 * not projected again, a card bill enters as what is left to pay on its due
 * date and later cycles as the mean of recent bills, accounts with no balance
 * and cards with no paying account are listed, and everyday spending leaves
 * out item lines, card payments and transfers. Date-sensitive cases call the
 * service with a fixed day; the API cases use the real clock. Amounts are
 * synthetic paise.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import { FINANCE_ALERT_TIME_ZONE } from '@/constants/finance.constants'
import type { Tenant } from '@/database/models/tenant.model'
import { FinanceExpectedItemRepository } from '@/repositories/finance-expected-item.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import { getForecast, type Forecast } from '@/services/finance/forecast.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import type { ExpectedItemSchedule } from '@/utilities/finance-schedule.utilities'
import { addDays } from '@/utilities/finance-schedule.utilities'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const itemRepository = new FinanceExpectedItemRepository()
const tenantIds: string[] = []
let maskCounter = 0

const TODAY = '2027-03-28'

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A household with an owner, "Salary account" and "Card A" paid from it.
 */
interface Home {
  tenant: Tenant
  token: string
  savingsId: string
  cardId: string
  cardMask: string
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
 * Add an account.
 * @param tenantId - The household.
 * @param kind - The account kind.
 * @param name - The account name.
 * @param paysFrom - The account a card is paid from.
 * @returns The account id and its last four digits.
 */
async function addAccount(
  tenantId: string,
  kind: string,
  name: string,
  paysFrom: string | null = null
): Promise<{ id: string; mask: string }> {
  const mask = String(3000 + (maskCounter += 1))
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask, pays_from_account_id)
    values (${tenantId}, 'hdfc', ${kind}, ${name}, ${mask}, ${paysFrom}) returning id`
  return { id: account!.id, mask }
}

/**
 * A fresh household with seeded categories.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Forecast Home',
    slug: `forecast-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  await request(app)
    .get(`/api/v1/tenants/${tenant.slug}/finance/categories`)
    .set('Authorization', `Bearer ${token}`)
  const savings = await addAccount(tenant.id, 'savings', 'Salary account')
  const card = await addAccount(tenant.id, 'credit_card', 'Card A', savings.id)
  return { tenant, token, savingsId: savings.id, cardId: card.id, cardMask: card.mask }
}

/**
 * Add an imported statement.
 * @param h - The household.
 * @param accountId - The account.
 * @param periodEnd - Its last day.
 * @param summary - The parser's summary.
 * @returns The statement id.
 */
async function addStatement(
  h: Home,
  accountId: string,
  periodEnd: string,
  summary: Record<string, unknown> = {}
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_start, period_end, summary)
    values (${h.tenant.id}, ${accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1,
            'imported', ${addDays(periodEnd, -30)}, ${periodEnd}, ${JSON.stringify(summary)}::jsonb)
    returning id`
  return row!.id
}

/**
 * Give the savings account a known balance: a statement closing on a day.
 * @param h - The household.
 * @param periodEnd - The balance date.
 * @param closingMinor - The closing balance.
 * @returns The statement id, for its lines.
 */
async function setBalance(h: Home, periodEnd: string, closingMinor: number): Promise<string> {
  return addStatement(h, h.savingsId, periodEnd, { closing_minor: closingMinor })
}

/**
 * Add a card statement.
 * @param h - The household.
 * @param periodEnd - The statement date.
 * @param totalDueMinor - The total due.
 * @param dueDate - The due date.
 * @returns The statement id.
 */
async function addCardStatement(
  h: Home,
  periodEnd: string,
  totalDueMinor: number,
  dueDate: string
): Promise<string> {
  return addStatement(h, h.cardId, periodEnd, {
    total_due_minor: totalDueMinor,
    due_date: dueDate,
    finance_charges_minor: 0,
  })
}

/**
 * One synthetic line.
 */
interface Line {
  accountId?: string
  statementId: string
  postedOn: string
  amountMinor: number
  merchant?: string
  direction?: 'debit' | 'credit'
  flags?: string[]
  balanceMinor?: number | null
  categoryId?: string | null
}

/**
 * Add one synthetic line; on the savings account by default.
 * @param h - The household.
 * @param line - The line.
 */
async function addLine(h: Home, line: Line): Promise<void> {
  const merchant = line.merchant ?? 'FAKESHOP'
  await sql`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant,
      amount_minor, direction, fingerprint, flags, balance_minor, category_id, category_source)
    values (${h.tenant.id}, ${line.accountId ?? h.savingsId}, ${line.statementId}, ${line.postedOn},
            ${merchant}, ${merchant}, ${line.amountMinor}, ${line.direction ?? 'debit'},
            ${randomUUID().replaceAll('-', '').repeat(2)}, ${line.flags ?? []}::text[],
            ${line.balanceMinor ?? null}, ${line.categoryId ?? null},
            ${line.categoryId ? 'user' : null})`
}

/**
 * A payment into the card, flagged as a transfer, printed on a card statement.
 * @param h - The household.
 * @param statementId - The card statement.
 * @param postedOn - The day.
 * @param amountMinor - The amount.
 */
async function payCard(
  h: Home,
  statementId: string,
  postedOn: string,
  amountMinor: number
): Promise<void> {
  await addLine(h, {
    accountId: h.cardId,
    statementId,
    postedOn,
    amountMinor,
    direction: 'credit',
    flags: ['transfer'],
    merchant: 'CREDIT CARD PAYMENT',
  })
}

/**
 * Add an expected item on the savings account.
 * @param h - The household.
 * @param options - The item.
 * @param options.name - Its name.
 * @param options.amountMinor - Its amount.
 * @param options.schedule - Its schedule.
 * @param options.startsOn - Its first day.
 * @param options.direction - In or out; out by default.
 * @param options.matchMerchant - The merchant its lines carry.
 * @param options.status - Confirmed by default.
 * @returns The item id.
 */
async function addItem(
  h: Home,
  options: {
    name: string
    amountMinor: number
    schedule: ExpectedItemSchedule
    startsOn: string
    direction?: 'inflow' | 'outflow'
    matchMerchant?: string | null
    status?: 'suggested' | 'confirmed' | 'dismissed'
  }
): Promise<string> {
  const row = await itemRepository.insert({
    tenantId: h.tenant.id,
    accountId: h.savingsId,
    name: options.name,
    direction: options.direction ?? 'outflow',
    amountMinor: options.amountMinor,
    schedule: options.schedule,
    startsOn: options.startsOn,
    endsOn: null,
    categoryId: null,
    matchMerchant: options.matchMerchant ?? null,
    source: 'user',
    status: options.status ?? 'confirmed',
    createdByUserId: null,
  })
  return row.id
}

/**
 * The forecast of the household's savings account.
 * @param forecast - The forecast.
 * @param h - The household.
 * @returns The account's forecast.
 */
function savingsOf(forecast: Forecast, h: Home): Forecast['accounts'][number] {
  const account = forecast.accounts.find((row) => row.accountId === h.savingsId)
  if (account === undefined) throw new Error('No forecast for the savings account.')
  return account
}

/**
 * GET the forecast.
 * @param h - The household.
 * @param query - The query string, with its `?`.
 * @param token - Whose session; the owner's by default.
 * @returns The response.
 */
async function getRoute(h: Home, query = '', token = h.token): Promise<Response> {
  return request(app)
    .get(`/api/v1/tenants/${h.tenant.slug}/finance/forecast${query}`)
    .set('Authorization', `Bearer ${token}`)
}

describe('GET /finance/forecast', () => {
  it('start_balance_is_latest_balance', async () => {
    const h = await home()
    const today = isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE)
    const balanceOn = addDays(today, -10)
    const statementId = await setBalance(h, balanceOn, 5_000_000)
    await addLine(h, {
      statementId,
      postedOn: addDays(today, -12),
      amountMinor: 100_000,
      balanceMinor: 4_200_000,
    })

    const response = await getRoute(h)

    expect(response.status).toBe(200)
    const body = data<Forecast>(response)
    expect(body.today).toBe(today)
    expect(body.stale).toEqual([])
    expect(body.unlinkedCards).toEqual([])
    const account = savingsOf(body, h)
    expect(account).toMatchObject({
      accountId: h.savingsId,
      name: 'Salary account',
      startBalanceMinor: 5_000_000,
      startOn: balanceOn,
      everydayDailyMinor: expect.any(Number) as unknown,
      events: [],
      warnings: [],
    })
    expect(account.days[0]).toEqual({
      on: balanceOn,
      balanceMinor: 5_000_000,
      balanceWithoutEverydayMinor: 5_000_000,
    })
    expect(account.days.at(-1)?.on).toBe(addDays(today, 90))
    expect(account.days).toHaveLength(101)
  })

  it('skips_seen_occurrences', async () => {
    const h = await home()
    const statementId = await setBalance(h, '2027-03-07', 10_000_000)
    // Rent on the 9th, paid early on the 6th (within 10% and 5 days): seen.
    await addItem(h, {
      name: 'Rent',
      amountMinor: 2_500_000,
      schedule: { kind: 'monthly', day: 9 },
      startsOn: '2027-01-01',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-03-06',
      amountMinor: 2_400_000,
      merchant: 'TEST RENT',
    })
    // A monthly move to another account, a transfer line on the 7th: seen.
    await addItem(h, {
      name: 'Move to savings',
      amountMinor: 1_000_000,
      schedule: { kind: 'monthly', day: 8 },
      startsOn: '2027-01-01',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-03-07',
      amountMinor: 1_000_000,
      merchant: 'OWN TRANSFER',
      flags: ['transfer'],
    })
    // The gym's merchant does not match the line of the same amount: not seen.
    await addItem(h, {
      name: 'Gym',
      amountMinor: 150_000,
      schedule: { kind: 'monthly', day: 10 },
      startsOn: '2027-01-01',
      matchMerchant: 'TEST GYM',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-03-06',
      amountMinor: 150_000,
      merchant: 'FAKESHOP',
    })
    // Insurance's amount is 20% off the line's: not seen.
    await addItem(h, {
      name: 'Insurance',
      amountMinor: 500_000,
      schedule: { kind: 'monthly', day: 11 },
      startsOn: '2027-01-01',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-03-07',
      amountMinor: 600_000,
      merchant: 'SOME INSURER',
    })
    // A hand-typed merchant matches the line's normalised one.
    await addItem(h, {
      name: 'Water',
      amountMinor: 300_000,
      schedule: { kind: 'monthly', day: 12 },
      startsOn: '2027-01-01',
      matchMerchant: ' test   water-board ',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-03-07',
      amountMinor: 90_000,
      merchant: 'TEST WATER BOARD',
    })
    // A suggested item never counts.
    await addItem(h, {
      name: 'Maybe',
      amountMinor: 70_000,
      schedule: { kind: 'monthly', day: 15 },
      startsOn: '2027-01-01',
      status: 'suggested',
    })

    const account = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)

    /**
     * The days an item's events fall on.
     * @param name - The item's name.
     * @returns The days.
     */
    const dates = (name: string): string[] =>
      account.events.filter((row) => row.name === name).map((row) => row.on)
    expect(dates('Rent')).toEqual(['2027-04-09', '2027-05-09', '2027-06-09'])
    expect(dates('Move to savings')).toEqual(['2027-04-08', '2027-05-08', '2027-06-08'])
    expect(dates('Gym')).toEqual(['2027-03-10', '2027-04-10', '2027-05-10', '2027-06-10'])
    expect(dates('Insurance')).toEqual(['2027-03-11', '2027-04-11', '2027-05-11', '2027-06-11'])
    expect(dates('Water')).toEqual(['2027-04-12', '2027-05-12', '2027-06-12'])
    expect(dates('Maybe')).toEqual([])
    expect(account.events[0]).toMatchObject({
      on: '2027-03-10',
      kind: 'expected',
      name: 'Gym',
      itemId: expect.any(String) as unknown,
      cardAccountId: null,
      direction: 'outflow',
      amountMinor: 150_000,
    })
  })

  it('card_bill_remaining_only', async () => {
    const h = await home()
    await setBalance(h, '2027-03-15', 10_000_000)
    const cardStatement = await addCardStatement(h, '2027-03-01', 4_000_000, '2027-03-25')
    await payCard(h, cardStatement, '2027-03-10', 1_500_000)

    const partly = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)
    expect(partly.events.filter((row) => row.kind === 'card_bill')).toEqual([
      {
        on: '2027-03-25',
        kind: 'card_bill',
        name: 'Card A bill',
        itemId: null,
        cardAccountId: h.cardId,
        direction: 'outflow',
        amountMinor: 2_500_000,
        balanceAfterMinor: expect.any(Number) as unknown,
      },
    ])

    // Fully paid by the balance date: nothing left to leave the account.
    const settled = await home()
    await setBalance(settled, '2027-03-15', 10_000_000)
    const settledStatement = await addCardStatement(settled, '2027-03-01', 4_000_000, '2027-03-25')
    await payCard(settled, settledStatement, '2027-03-10', 1_500_000)
    await payCard(settled, settledStatement, '2027-03-14', 2_500_000)
    const paid = savingsOf(await getForecast(settled.tenant.id, TODAY, 90), settled)
    expect(paid.events.filter((row) => row.kind === 'card_bill')).toEqual([])
  })

  it('payment_after_balance_date_still_an_outflow', async () => {
    const h = await home()
    await setBalance(h, '2027-03-15', 10_000_000)
    const cardStatement = await addCardStatement(h, '2027-03-01', 4_000_000, '2027-03-25')
    await payCard(h, cardStatement, '2027-03-10', 1_500_000)
    // Paid after the balance date: the money is still in the start balance.
    await payCard(h, cardStatement, '2027-03-20', 2_500_000)

    const account = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)

    expect(
      account.events
        .filter((row) => row.kind === 'card_bill')
        .map((row) => [row.on, row.amountMinor])
    ).toEqual([['2027-03-25', 2_500_000]])
  })

  it('earlier_bill_paid_after_balance_date', async () => {
    const h = await home()
    // Earlier bill: 200,000 paid before the balance date, 1,000,000 after it.
    await setBalance(h, '2027-03-01', 10_000_000)
    const earlier = await addCardStatement(h, '2027-02-24', 1_200_000, '2027-03-16')
    const latest = await addCardStatement(h, '2027-03-24', 500_000, '2027-04-13')
    await payCard(h, earlier, '2027-02-26', 200_000)
    await payCard(h, latest, '2027-03-12', 1_000_000)
    // Part of the latest bill, paid after its statement date: still to leave the balance.
    await payCard(h, latest, '2027-03-26', 100_000)

    const account = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)

    const bills = account.events.filter((row) => row.kind === 'card_bill')
    expect(bills.map((row) => [row.on, row.amountMinor])).toEqual([
      ['2027-03-16', 1_000_000],
      ['2027-04-13', 500_000],
    ])
    expect(bills.reduce((sum, row) => sum + row.amountMinor, 0)).toBe(1_500_000)
  })

  it('known_bill_is_the_latest_statement_only', async () => {
    const h = await home()
    await setBalance(h, '2027-02-01', 10_000_000)
    // Both fall due after the balance date; the later total carries the earlier one.
    await addCardStatement(h, '2027-02-01', 4_000_000, '2027-02-20')
    await addCardStatement(h, '2027-03-01', 7_000_000, '2027-03-20')

    const account = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)

    expect(
      account.events
        .filter((row) => row.kind === 'card_bill')
        .map((row) => [row.on, row.amountMinor])
    ).toEqual([['2027-03-20', 7_000_000]])
  })

  it('estimated_next_cycles', async () => {
    const h = await home()
    await setBalance(h, '2027-03-25', 10_000_000)
    await addCardStatement(h, '2026-12-01', 9_000_000, '2026-12-20')
    await addCardStatement(h, '2027-01-01', 3_000_000, '2027-01-20')
    await addCardStatement(h, '2027-02-01', 4_000_000, '2027-02-20')
    // The latest bill fell due before the balance date: not a known bill.
    await addCardStatement(h, '2027-03-01', 5_000_000, '2027-03-20')

    const account = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)

    expect(account.events.filter((row) => row.kind === 'card_bill')).toEqual([])
    expect(
      account.events.map((row) => [row.on, row.kind, row.name, row.amountMinor, row.cardAccountId])
    ).toEqual([
      ['2027-04-20', 'card_bill_estimate', 'Card A bill', 4_000_000, h.cardId],
      ['2027-05-20', 'card_bill_estimate', 'Card A bill', 4_000_000, h.cardId],
      ['2027-06-20', 'card_bill_estimate', 'Card A bill', 4_000_000, h.cardId],
    ])
  })

  it('estimated_cycles_follow_a_known_bill', async () => {
    const h = await home()
    await setBalance(h, '2027-03-15', 10_000_000)
    await addCardStatement(h, '2027-03-01', 3_000_000, '2027-03-31')

    const account = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)

    // A due day of 31 falls on the last day of a shorter month.
    expect(account.events.map((row) => [row.on, row.kind, row.amountMinor])).toEqual([
      ['2027-03-31', 'card_bill', 3_000_000],
      ['2027-04-30', 'card_bill_estimate', 3_000_000],
      ['2027-05-31', 'card_bill_estimate', 3_000_000],
    ])
  })

  it('stale_and_unlinked', async () => {
    const h = await home()
    // The savings account has no balance; Card A is paid from it.
    await addCardStatement(h, '2027-03-01', 3_000_000, '2027-03-25')
    const unlinked = await addAccount(h.tenant.id, 'credit_card', 'Card B')
    const gone = await addAccount(h.tenant.id, 'savings', 'Old account')
    const orphan = await addAccount(h.tenant.id, 'credit_card', 'Card C', gone.id)
    await sql`update finance_accounts set deleted_at = now() where id = ${gone.id}`
    const prepaid = await addAccount(h.tenant.id, 'prepaid', 'Travel wallet')
    const notSavings = await addAccount(h.tenant.id, 'credit_card', 'Card D', prepaid.id)
    const second = await addAccount(h.tenant.id, 'savings', 'Second account')
    await addStatement(h, second.id, '2027-03-20', { closing_minor: 700_000 })

    const forecast = await getForecast(h.tenant.id, TODAY, 90)

    expect(forecast.stale).toEqual([
      { accountId: h.savingsId, name: 'Salary account', startOn: null },
    ])
    expect(forecast.unlinkedCards).toEqual([
      { accountId: unlinked.id, name: 'Card B', reason: 'no_paying_account' },
      { accountId: orphan.id, name: 'Card C', reason: 'no_paying_account' },
      { accountId: notSavings.id, name: 'Card D', reason: 'paying_account_not_savings' },
    ])
    expect(forecast.accounts.map((row) => row.accountId)).toEqual([second.id])
    expect(forecast.accounts[0]?.events).toEqual([])
  })

  it('everyday_excludes_items_and_card_payments', async () => {
    const h = await home()
    // Balance date in March: the full months are December, January and February.
    const statementId = await setBalance(h, '2027-03-15', 10_000_000)
    const [spend] = await sql<{ id: string }[]>`
      select id from finance_categories where tenant_id = ${h.tenant.id} and kind = 'spend' limit 1`
    for (const day of ['2026-12-10', '2027-01-10', '2027-02-10']) {
      await addLine(h, { statementId, postedOn: day, amountMinor: 300_000 })
    }
    // Outside the three months.
    await addLine(h, { statementId, postedOn: '2026-11-30', amountMinor: 9_000_000 })
    await addLine(h, { statementId, postedOn: '2027-03-01', amountMinor: 9_000_000 })
    // A card payment and a transfer, even one a person put in a spend category.
    await addLine(h, {
      statementId,
      postedOn: '2027-01-15',
      amountMinor: 2_000_000,
      flags: ['card_payment'],
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-01-16',
      amountMinor: 1_000_000,
      flags: ['transfer'],
      categoryId: spend!.id,
    })
    // Lines of confirmed items, even items whose start is after the window.
    await addItem(h, {
      name: 'Rent',
      amountMinor: 2_500_000,
      schedule: { kind: 'monthly', day: 5 },
      startsOn: '2027-04-01',
      matchMerchant: 'TEST RENT',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-01-05',
      amountMinor: 2_500_000,
      merchant: 'TEST RENT',
    })
    await addItem(h, {
      name: 'School fees',
      amountMinor: 1_000_000,
      schedule: { kind: 'monthly', day: 10 },
      startsOn: '2027-04-01',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-02-11',
      amountMinor: 1_050_000,
      merchant: 'SCHOOL',
    })
    // Every three months from May falls on 20 February: that line is the item's.
    await addItem(h, {
      name: 'Quarterly',
      amountMinor: 700_000,
      schedule: { kind: 'every_n_months', n: 3, day: 20 },
      startsOn: '2027-05-20',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-02-19',
      amountMinor: 700_000,
      merchant: 'QUARTERLY',
    })
    // Every two months from May never falls in February: that line still counts.
    await addItem(h, {
      name: 'Bimonthly',
      amountMinor: 400_000,
      schedule: { kind: 'every_n_months', n: 2, day: 25 },
      startsOn: '2027-05-25',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-02-25',
      amountMinor: 400_000,
      merchant: 'NOT DUE',
    })
    // A suggested item's line still counts.
    await addItem(h, {
      name: 'Gym',
      amountMinor: 150_000,
      schedule: { kind: 'monthly', day: 3 },
      startsOn: '2027-01-01',
      matchMerchant: 'TEST GYM',
      status: 'suggested',
    })
    await addLine(h, {
      statementId,
      postedOn: '2027-01-03',
      amountMinor: 150_000,
      merchant: 'TEST GYM',
    })
    // Spending on the card is not the savings account's.
    const cardStatement = await addCardStatement(h, '2027-02-01', 0, '2027-02-20')
    await addLine(h, {
      accountId: h.cardId,
      statementId: cardStatement,
      postedOn: '2027-01-20',
      amountMinor: 5_000_000,
    })

    const account = savingsOf(await getForecast(h.tenant.id, TODAY, 90), h)

    // (3 × 300,000 + 150,000 + 400,000) / 3 / 30.44 = 15,878.23…
    expect(account.everydayDailyMinor).toBe(15_878)
    expect(account.days[1]).toEqual({
      on: '2027-03-16',
      balanceMinor: 10_000_000 - 15_878,
      balanceWithoutEverydayMinor: 10_000_000,
    })
  })

  it('days_validation', async () => {
    const h = await home()
    const today = isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE)
    await setBalance(h, today, 1_000_000)

    const short = await getRoute(h, '?days=30')
    const long = await getRoute(h, '?days=180')
    const tooShort = await getRoute(h, '?days=29')
    const tooLong = await getRoute(h, '?days=181')
    const word = await getRoute(h, '?days=soon')
    const fraction = await getRoute(h, '?days=45.5')
    const unknown = await getRoute(h, '?weeks=4')

    expect(savingsOf(data<Forecast>(short), h).days).toHaveLength(31)
    expect(savingsOf(data<Forecast>(long), h).days).toHaveLength(181)
    for (const response of [tooShort, tooLong, word, fraction, unknown]) {
      expect(response.status).toBe(400)
    }
  })

  it('non_member_404', async () => {
    const h = await home()
    const stranger = strongSessionToken(await createTrackedUser())

    const response = await getRoute(h, '', stranger)

    expect(response.status).toBe(404)
  })
})
