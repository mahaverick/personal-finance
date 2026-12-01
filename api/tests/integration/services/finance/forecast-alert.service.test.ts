/**
 * @file The forecast shortfall alert against the real database and
 * notification queue with a fixed clock: an account whose forecast goes
 * below zero within 30 days alerts in-app and by email, once per account and
 * month; nothing beyond day 30; the notice names the account, the day and
 * the amount, never a merchant or an item. The daily run and the reconcile
 * pass both evaluate it. Amounts are synthetic paise.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { FINANCE_ALERT_TIME_ZONE } from '@/constants/finance.constants'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import type { NotificationJobData } from '@/jobs/notification.job'
import { FinanceExpectedItemRepository } from '@/repositories/finance-expected-item.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { reconcileQuietly } from '@/services/finance/finance-reconcile.service'
import {
  evaluateForecastAlerts,
  runForecastAlerts,
} from '@/services/finance/forecast-alert.service'
import { closeQueue, getEmailQueue, getNotificationQueue } from '@/services/queue.service'
import {
  renderFinanceCardAlertTemplate,
  type FinanceCardAlertVariables,
} from '@/templates/email/finance-card-alert.template'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { addDays } from '@/utilities/finance-schedule.utilities'
import { truncateAuditLogs } from '../../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'
import { queuedJobs } from '../../../helpers/queue-jobs'

const tenantRepository = new TenantRepository()
const membershipRepository = new UserMembershipRepository()
const itemRepository = new FinanceExpectedItemRepository()
const tenantIds: string[] = []

const TODAY = '2027-03-28'
const NOW = new Date(`${TODAY}T10:00:00+05:30`)

beforeEach(async () => {
  await getNotificationQueue().obliterate({ force: true })
})

afterEach(async () => {
  await truncateAuditLogs()
  await getNotificationQueue().obliterate({ force: true })
  await getEmailQueue().obliterate({ force: true })
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

afterAll(async () => {
  await closeQueue()
})

/**
 * A household of two with "Salary account" holding a known balance.
 */
interface Home {
  tenant: Tenant
  owner: User
  partner: User
  savingsId: string
}

/**
 * A household whose savings account closed a statement on a day.
 * @param balanceOn - The balance date.
 * @param closingMinor - The closing balance.
 * @param hasIncome - Whether it has a confirmed inflow item; true by default.
 * @returns The household.
 */
async function home(balanceOn: string, closingMinor: number, hasIncome = true): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const partner = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Forecast Alert Home',
    slug: `forecast-alert-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  await membershipRepository.create({ userId: partner.id, tenantId: tenant.id, role: 'editor' })
  const [savings] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Salary account', '3001') returning id`
  await sql`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_start, period_end, summary)
    values (${tenant.id}, ${savings!.id}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1,
            'imported', ${addDays(balanceOn, -30)}, ${balanceOn}, ${JSON.stringify({ closing_minor: closingMinor })}::jsonb)`
  const household = { tenant, owner, partner, savingsId: savings!.id }
  // Income is known unless a test says otherwise.
  if (hasIncome) await addIncome(household, 'confirmed')
  return household
}

/**
 * A confirmed one-off monthly outflow on the savings account.
 * @param h - The household.
 * @param name - The item's name.
 * @param amountMinor - The amount.
 * @param on - Its first (and so next) day.
 */
async function addRent(h: Home, name: string, amountMinor: number, on: string): Promise<void> {
  await itemRepository.insert({
    tenantId: h.tenant.id,
    accountId: h.savingsId,
    name,
    direction: 'outflow',
    amountMinor,
    schedule: { kind: 'monthly', day: Number(on.slice(8)) },
    startsOn: on,
    endsOn: null,
    categoryId: null,
    matchMerchant: null,
    source: 'user',
    status: 'confirmed',
    createdByUserId: null,
  })
}

/**
 * An inflow item on the savings account, far enough ahead not to move the
 * forecast (a confirmed one is "income known"), made a day before the clock.
 * @param h - The household.
 * @param status - Its status.
 * @param accountId - Its account; the savings account by default.
 * @param options - Its amount (₹50,000 by default) and how many days before the clock it was made (1 by default).
 * @param options.amountMinor - Paise.
 * @param options.daysAgo - Days before the clock.
 */
async function addIncome(
  h: Home,
  status: 'suggested' | 'confirmed' | 'dismissed',
  accountId = h.savingsId,
  options: { amountMinor?: number; daysAgo?: number } = {}
): Promise<string> {
  const row = await itemRepository.insert({
    tenantId: h.tenant.id,
    accountId,
    name: 'TEST SALARY',
    direction: 'inflow',
    amountMinor: options.amountMinor ?? 5_000_000,
    schedule: { kind: 'once', on: '2029-01-01' },
    startsOn: '2029-01-01',
    endsOn: null,
    categoryId: null,
    matchMerchant: null,
    source: 'user',
    status,
    createdByUserId: null,
  })
  const made = new Date(NOW.getTime() - (options.daysAgo ?? 1) * 86_400_000)
  await sql`update finance_expected_items set created_at = ${made.toISOString()}::timestamptz where id = ${row.id}`
  return row.id
}

/**
 * The household's alert rows.
 * @param h - The household.
 * @returns Kind, key, account and delivery.
 */
async function alertsOf(
  h: Home
): Promise<{ kind: string; dedupeKey: string; accountId: string | null; isEmailed: boolean }[]> {
  return sql`
    select kind, dedupe_key as "dedupeKey", account_id as "accountId", is_emailed as "isEmailed"
    from finance_alerts where tenant_id = ${h.tenant.id} order by dedupe_key`
}

/**
 * The household members' queued notices.
 * @param h - The household.
 * @returns The jobs' data.
 */
async function noticesOf(h: Home): Promise<NotificationJobData[]> {
  const userIds = new Set([h.owner.id, h.partner.id])
  const jobs = await queuedJobs<NotificationJobData>(getNotificationQueue())
  return jobs.map((job) => job.data).filter((data) => userIds.has(data.userId))
}

describe('forecast shortfall alert', () => {
  it('fires_when_below_zero_within_30_days', async () => {
    const h = await home(TODAY, 1_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')

    await evaluateForecastAlerts(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([
      {
        kind: 'forecast_shortfall',
        dedupeKey: `forecast-short:${h.savingsId}:2027-03`,
        accountId: h.savingsId,
        isEmailed: true,
      },
    ])
    const notices = await noticesOf(h)
    expect(notices).toHaveLength(2)
    expect(notices.every((notice) => notice.type === 'finance_forecast_shortfall')).toBe(true)
    expect(notices[0]?.body).toContain(
      'Salary account may go below zero around 5 April 2027 (forecast −₹15,000). Check upcoming bills on the Planning page.'
    )
    const variables = notices[0]?.email?.variables as unknown as FinanceCardAlertVariables
    const rendered = renderFinanceCardAlertTemplate(variables)
    expect(rendered.text).toContain('Open ')
    expect(rendered.text).toContain('to see the Planning page.')
    expect(rendered.html).toContain('to see the Planning page.')
    expect(rendered.text).not.toContain('see the statement')
    expect(rendered.text).not.toContain('your budgets')
  })

  it('includes_day_30_and_not_beyond', async () => {
    const edge = await home(TODAY, 1_000_000)
    await addRent(edge, 'TEST RENT', 2_500_000, addDays(TODAY, 30))
    const beyond = await home(TODAY, 1_000_000)
    await addRent(beyond, 'TEST RENT', 2_500_000, addDays(TODAY, 31))

    await evaluateForecastAlerts(edge.tenant.id, NOW)
    await evaluateForecastAlerts(beyond.tenant.id, NOW)

    expect(await alertsOf(edge)).toHaveLength(1)
    expect(await alertsOf(beyond)).toEqual([])
    expect(await noticesOf(beyond)).toEqual([])
  })

  it('not_beyond_30_days', async () => {
    const h = await home(TODAY, 1_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-05-20')
    await evaluateForecastAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
  })

  it('stays_quiet_when_the_balance_holds', async () => {
    const h = await home(TODAY, 5_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')
    await evaluateForecastAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
  })

  it('once_per_account_per_month', async () => {
    const h = await home(TODAY, 1_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')

    await evaluateForecastAlerts(h.tenant.id, NOW)
    await evaluateForecastAlerts(h.tenant.id, new Date('2027-03-30T10:00:00+05:30'))
    expect(await alertsOf(h)).toHaveLength(1)
    expect(await noticesOf(h)).toHaveLength(2)

    await evaluateForecastAlerts(h.tenant.id, new Date('2027-04-02T10:00:00+05:30'))
    const keys = await alertsOf(h)
    expect(keys.map((alert) => alert.dedupeKey)).toEqual([
      `forecast-short:${h.savingsId}:2027-03`,
      `forecast-short:${h.savingsId}:2027-04`,
    ])
  })

  it('copy_without_merchants', async () => {
    const h = await home(TODAY, 1_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')
    const [statement] = await sql<{ id: string }[]>`
      select id from finance_statements where tenant_id = ${h.tenant.id} limit 1`
    await sql`
      insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags)
      values (${h.tenant.id}, ${h.savingsId}, ${statement!.id}, '2027-03-10', 'FAKESHOP ORDER', 'FAKESHOP', 100_000, 'debit', ${randomUUID().replaceAll('-', '').repeat(2)}, ${[]}::text[])`

    await evaluateForecastAlerts(h.tenant.id, NOW)

    const notices = await noticesOf(h)
    expect(notices.length).toBeGreaterThan(0)
    const everything = JSON.stringify(notices)
    expect(everything).not.toContain('FAKESHOP')
    expect(everything).not.toContain('TEST RENT')
  })

  it('stale_account_never_alerts', async () => {
    const h = await home(TODAY, 1_000_000)
    await sql`delete from finance_statements where tenant_id = ${h.tenant.id}`
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')
    await evaluateForecastAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
  })
})

describe('onboarding income guard', () => {
  it('no_shortfall_without_income', async () => {
    const h = await home(TODAY, 1_000_000, false)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')
    await evaluateForecastAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
    expect(await noticesOf(h)).toEqual([])
  })

  it('no_shortfall_while_inflow_suggestion_pending', async () => {
    const h = await home(TODAY, 1_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')
    const suggestedId = await addIncome(h, 'suggested')
    const [other] = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
      values (${h.tenant.id}, 'hdfc', 'savings', 'Other account', '3002') returning id`
    await sql`
      insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_start, period_end, summary)
      values (${h.tenant.id}, ${other!.id}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1,
              'imported', ${addDays(TODAY, -30)}, ${TODAY}, ${JSON.stringify({ closing_minor: 1_000_000 })}::jsonb)`
    await itemRepository.insert({
      tenantId: h.tenant.id,
      accountId: other!.id,
      name: 'OTHER RENT',
      direction: 'outflow',
      amountMinor: 2_500_000,
      schedule: { kind: 'monthly', day: 5 },
      startsOn: '2027-04-05',
      endsOn: null,
      categoryId: null,
      matchMerchant: null,
      source: 'user',
      status: 'confirmed',
      createdByUserId: null,
    })

    await evaluateForecastAlerts(h.tenant.id, NOW)

    // Only the account without a pending suggestion alerts.
    const first = await alertsOf(h)
    expect(first.map((alert) => alert.accountId)).toEqual([other!.id])

    // Dismissing the suggestion releases the first account.
    await sql`update finance_expected_items set status = 'dismissed' where id = ${suggestedId}`
    await evaluateForecastAlerts(h.tenant.id, NOW)
    const both = await alertsOf(h)
    expect(new Set(both.map((alert) => alert.accountId))).toEqual(new Set([h.savingsId, other!.id]))
  })

  it('old_or_small_suggestion_does_not_mute', async () => {
    const small = await home(TODAY, 1_000_000)
    await addRent(small, 'TEST RENT', 2_500_000, '2027-04-05')
    await addIncome(small, 'suggested', small.savingsId, { amountMinor: 999_999 })
    const old = await home(TODAY, 1_000_000)
    await addRent(old, 'TEST RENT', 2_500_000, '2027-04-05')
    await addIncome(old, 'suggested', old.savingsId, { daysAgo: 31 })
    const fresh = await home(TODAY, 1_000_000)
    await addRent(fresh, 'TEST RENT', 2_500_000, '2027-04-05')
    await addIncome(fresh, 'suggested', fresh.savingsId, { amountMinor: 1_000_000, daysAgo: 30 })

    for (const h of [small, old, fresh]) await evaluateForecastAlerts(h.tenant.id, NOW)

    expect(await alertsOf(small)).toHaveLength(1)
    expect(await alertsOf(old)).toHaveLength(1)
    expect(await alertsOf(fresh)).toEqual([])
  })

  it('shortfall_after_income_confirmed', async () => {
    const h = await home(TODAY, 1_000_000, false)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')
    const incomeId = await addIncome(h, 'suggested')
    await evaluateForecastAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])

    await sql`update finance_expected_items set status = 'confirmed' where id = ${incomeId}`
    await evaluateForecastAlerts(h.tenant.id, NOW)

    expect(await alertsOf(h)).toHaveLength(1)
  })
})

describe('window and staleness', () => {
  it('alerts_on_a_balance_60_days_old_and_not_61', async () => {
    const fresh = await home(addDays(TODAY, -60), 1_000_000)
    await addRent(fresh, 'TEST RENT', 2_500_000, '2027-04-05')
    const stale = await home(addDays(TODAY, -61), 1_000_000)
    await addRent(stale, 'TEST RENT', 2_500_000, '2027-04-05')

    await evaluateForecastAlerts(fresh.tenant.id, NOW)
    await evaluateForecastAlerts(stale.tenant.id, NOW)

    expect(await alertsOf(fresh)).toHaveLength(1)
    expect(await alertsOf(stale)).toEqual([])
    expect(await noticesOf(stale)).toEqual([])
  })

  it('ignores_a_dip_before_today', async () => {
    // Rent 5 days ago dips the balance below zero until a salary lifts it 2 days ago.
    const h = await home(addDays(TODAY, -10), 1_000_000)
    await addRent(h, 'TEST RENT', 2_000_000, addDays(TODAY, -5))
    await itemRepository.insert({
      tenantId: h.tenant.id,
      accountId: h.savingsId,
      name: 'TEST SALARY',
      direction: 'inflow',
      amountMinor: 50_000_000,
      schedule: { kind: 'monthly', day: Number(addDays(TODAY, -2).slice(8)) },
      startsOn: addDays(TODAY, -2),
      endsOn: null,
      categoryId: null,
      matchMerchant: null,
      source: 'user',
      status: 'confirmed',
      createdByUserId: null,
    })

    await evaluateForecastAlerts(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([])
  })

  it('skips_a_household_without_a_savings_account', async () => {
    const h = await home(TODAY, 1_000_000)
    await sql`update finance_accounts set deleted_at = now() where id = ${h.savingsId}`
    const run = await evaluateForecastAlerts(h.tenant.id, NOW)
    expect(run).toEqual({ recorded: 0, pending: 0 })
  })
})

describe('triggers', () => {
  it('daily_run_includes_forecast', async () => {
    const h = await home(TODAY, 1_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, '2027-04-05')

    const run = await runForecastAlerts(NOW)

    expect(run.households).toBeGreaterThanOrEqual(1)
    const alerts = await alertsOf(h)
    expect(alerts.map((alert) => alert.kind)).toEqual(['forecast_shortfall'])
  })

  it('reconcile_pass_includes_forecast', async () => {
    const today = isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE)
    const h = await home(today, 1_000_000)
    await addRent(h, 'TEST RENT', 2_500_000, addDays(today, 5))

    await reconcileQuietly(h.tenant.id, undefined, { useAi: false })

    const alerts = await alertsOf(h)
    expect(alerts.map((alert) => alert.kind)).toEqual(['forecast_shortfall'])
  })
})
