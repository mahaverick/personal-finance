/**
 * @file The budget and spend-target alerts against the real database and
 * notification queue with a fixed clock: a warning at the budget's warning
 * percentage, an exceeded alert at the full amount (which replaces the
 * warning when both are crossed at once), each once per budget and month
 * whatever happens to the lines after; previous-month alerts for a late
 * statement and none for older months; a behind alert once per calendar
 * month, only while the target runs, and a reached alert once. The notices
 * name categories, people, targets, amounts and months, never a merchant.
 * Amounts are synthetic paise.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import type { NotificationJobData } from '@/jobs/notification.job'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { evaluateBudgetAlerts, runBudgetAlerts } from '@/services/finance/budget-alert.service'
import { reconcileQuietly } from '@/services/finance/finance-reconcile.service'
import { closeQueue, getEmailQueue, getNotificationQueue } from '@/services/queue.service'
import {
  renderFinanceCardAlertTemplate,
  type FinanceCardAlertVariables,
} from '@/templates/email/finance-card-alert.template'
import { truncateAuditLogs } from '../../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'
import { queuedJobs } from '../../../helpers/queue-jobs'

const tenantRepository = new TenantRepository()
const membershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []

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
 * A household of two with a savings account, a card and a statement for lines.
 */
interface Home {
  tenant: Tenant
  owner: User
  partner: User
  savingsId: string
  cardId: string
  statementId: string
  cardStatementId: string
  categoryId: string
  memberId: string
}

/**
 * The household's instant: an Asia/Kolkata local time.
 * @param local - `YYYY-MM-DDTHH:mm`.
 * @returns The instant.
 */
function ist(local: string): Date {
  return new Date(`${local}:00+05:30`)
}

/**
 * Insert a statement.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @returns Its id.
 */
async function addStatement(tenantId: string, accountId: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_end)
    values (${tenantId}, ${accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', '2099-12-31')
    returning id`
  return row?.id ?? ''
}

/**
 * A household with Food (spend), a person, a savings account and a card.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const partner = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Budget Alert Home',
    slug: `budget-alert-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  await membershipRepository.create({ userId: partner.id, tenantId: tenant.id, role: 'editor' })
  const [savings] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Joint Savings', '1234') returning id`
  const [card] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'credit_card', 'Regalia', '2958') returning id`
  const [category] = await sql<{ id: string }[]>`
    insert into finance_categories (tenant_id, name, kind) values (${tenant.id}, 'Food delivery', 'spend') returning id`
  const [member] = await sql<{ id: string }[]>`
    insert into finance_members (tenant_id, display_name) values (${tenant.id}, 'Test Person B') returning id`
  return {
    tenant,
    owner,
    partner,
    savingsId: savings!.id,
    cardId: card!.id,
    statementId: await addStatement(tenant.id, savings!.id),
    cardStatementId: await addStatement(tenant.id, card!.id),
    categoryId: category!.id,
    memberId: member!.id,
  }
}

/**
 * Add a line on an account.
 * @param h - The household.
 * @param amountMinor - The amount.
 * @param postedOn - The day.
 * @param options - Where and how.
 * @param options.categoryId - Its category; Food delivery by default.
 * @param options.card - True for the card account.
 * @returns The line's id.
 */
async function addLine(
  h: Home,
  amountMinor: number,
  postedOn: string,
  options: { categoryId?: string | null; card?: boolean } = {}
): Promise<string> {
  const category = options.categoryId === undefined ? h.categoryId : options.categoryId
  const [row] = await sql<{ id: string }[]>`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags, category_id, category_source)
    values (${h.tenant.id}, ${options.card === true ? h.cardId : h.savingsId},
            ${options.card === true ? h.cardStatementId : h.statementId}, ${postedOn}, 'FAKESHOP', 'FAKESHOP',
            ${amountMinor}, 'debit', ${randomUUID().replaceAll('-', '').repeat(2)}, ${[]}::text[], ${category}, 'user')
    returning id`
  return row?.id ?? ''
}

/**
 * Add the household's Food delivery budget.
 * @param h - The household.
 * @param amountMinor - The amount.
 * @param options - The person and warning percentage.
 * @param options.memberId - The person the budget limits.
 * @param options.warnPct - The warning percentage.
 * @param options.createdAt - When it was created; the start of 2026 by default.
 * @returns The budget's id.
 */
async function addBudget(
  h: Home,
  amountMinor: number,
  options: { memberId?: string; warnPct?: number; createdAt?: string } = {}
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_budgets (tenant_id, category_id, member_id, amount_minor, warn_pct, created_at)
    values (${h.tenant.id}, ${h.categoryId}, ${options.memberId ?? null}, ${amountMinor}, ${options.warnPct ?? 80}, ${options.createdAt ?? '2026-01-01T00:00:00+05:30'})
    returning id`
  return row?.id ?? ''
}

/**
 * Add a spend target on the card.
 * @param h - The household.
 * @param amountMinor - The amount.
 * @param startsOn - First day.
 * @param endsOn - Last day.
 * @returns The target's id.
 */
async function addTarget(
  h: Home,
  amountMinor: number,
  startsOn: string,
  endsOn: string
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_spend_targets (tenant_id, account_id, name, amount_minor, starts_on, ends_on)
    values (${h.tenant.id}, ${h.cardId}, 'Test card target', ${amountMinor}, ${startsOn}, ${endsOn})
    returning id`
  return row?.id ?? ''
}

/**
 * The household's alert rows, oldest first.
 * @param h - The household.
 * @returns Kind, key and delivery.
 */
async function alertsOf(
  h: Home
): Promise<{ kind: string; dedupeKey: string; isEmailed: boolean; notifiedAt: Date | null }[]> {
  return sql`
    select kind, dedupe_key as "dedupeKey", is_emailed as "isEmailed", notified_at as "notifiedAt"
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

/**
 * The kinds of the household's alerts, by dedupe key.
 * @param h - The household.
 * @returns The kinds.
 */
async function kindsOf(h: Home): Promise<string[]> {
  const alerts = await alertsOf(h)
  return alerts.map((alert) => alert.kind)
}

/**
 * The dedupe keys of the household's alerts.
 * @param h - The household.
 * @returns The keys.
 */
async function keysOf(h: Home): Promise<string[]> {
  const alerts = await alertsOf(h)
  return alerts.map((alert) => alert.dedupeKey)
}

/**
 * The kind and email delivery of each of the household's alerts.
 * @param h - The household.
 * @returns Pairs of kind and whether it is emailed.
 */
async function deliveryOf(h: Home): Promise<[string, boolean][]> {
  const alerts = await alertsOf(h)
  return alerts.map((alert) => [alert.kind, alert.isEmailed])
}

/**
 * The household members' queued notices of one type.
 * @param h - The household.
 * @param type - The notification type.
 * @returns The jobs' data.
 */
async function noticesOfType(h: Home, type: string): Promise<NotificationJobData[]> {
  const notices = await noticesOf(h)
  return notices.filter((data) => data.type === type)
}

/**
 * The text of the first queued notice of the household's members.
 * @param h - The household.
 * @returns The body, or undefined when none is queued.
 */
async function firstBody(h: Home): Promise<string | undefined> {
  const notices = await noticesOf(h)
  return notices[0]?.body
}

const NOW = ist('2026-11-23T08:00')

describe('budget alerts', () => {
  it('warning_at_80_then_exceeded_at_100', async () => {
    const h = await home()
    const budgetId = await addBudget(h, 1_000_000)
    await addLine(h, 790_000, '2026-11-05')
    await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])

    await addLine(h, 10_000, '2026-11-06')
    const warned = await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(warned.recorded).toBe(1)
    expect(await alertsOf(h)).toEqual([
      expect.objectContaining({
        kind: 'budget_warning',
        dedupeKey: `budget-warn:${budgetId}:2026-11`,
        isEmailed: false,
      }),
    ])
    const warnNotices = await noticesOf(h)
    expect(warnNotices).toHaveLength(2)
    expect(warnNotices[0]).toMatchObject({
      type: 'finance_budget_warning',
      body: expect.stringContaining(
        'Food delivery: ₹8,000 of ₹10,000 spent in November 2026 (80%).'
      ) as unknown,
    })
    expect(warnNotices[0]?.email).toBeUndefined()

    await addLine(h, 200_000, '2026-11-07')
    await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(await deliveryOf(h)).toEqual([
      ['budget_exceeded', true],
      ['budget_warning', false],
    ])
    const over = await noticesOfType(h, 'finance_budget_exceeded')
    expect(over).toHaveLength(2)
    expect(over[0]?.body).toContain('Food delivery: has reached its budget.')
    expect(over[0]?.email).toMatchObject({ templateKey: 'finance_card_alert' })
  })

  it('emails_close_with_the_budgets_line_and_card_emails_do_not', async () => {
    const h = await home()
    await addBudget(h, 1_000_000)
    await addLine(h, 1_200_000, '2026-11-05')
    await addTarget(h, 1_200_000, '2026-04-01', '2027-03-31')

    await evaluateBudgetAlerts(h.tenant.id, NOW)

    for (const type of ['finance_budget_exceeded', 'finance_spend_target_behind']) {
      const notices = await noticesOfType(h, type)
      expect(notices).toHaveLength(2)
      const variables = notices[0]?.email?.variables as unknown as FinanceCardAlertVariables
      const rendered = renderFinanceCardAlertTemplate(variables)
      expect(rendered.text).not.toContain('see the statement')
      expect(rendered.text).toContain('to see your budgets.')
      expect(rendered.html).toContain('to see your budgets.')
    }
  })

  it('dedupes_per_month', async () => {
    const h = await home()
    await addBudget(h, 1_000_000)
    const lineId = await addLine(h, 1_200_000, '2026-11-05')
    await evaluateBudgetAlerts(h.tenant.id, NOW)
    await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toHaveLength(1)

    await sql`update finance_transactions set category_id = null where id = ${lineId}`
    await evaluateBudgetAlerts(h.tenant.id, NOW)
    await sql`update finance_transactions set category_id = ${h.categoryId} where id = ${lineId}`
    await evaluateBudgetAlerts(h.tenant.id, NOW)

    expect(await kindsOf(h)).toEqual(['budget_exceeded'])
    expect(await noticesOfType(h, 'finance_budget_exceeded')).toHaveLength(2)
  })

  it('both_thresholds_at_once_records_exceeded_only', async () => {
    const h = await home()
    await addBudget(h, 1_000_000)
    await addLine(h, 1_000_000, '2026-11-05')

    await evaluateBudgetAlerts(h.tenant.id, NOW)

    expect(await kindsOf(h)).toEqual(['budget_exceeded'])
  })

  it('previous_month_late_statement_alerts', async () => {
    const h = await home()
    const budgetId = await addBudget(h, 1_000_000)
    await addLine(h, 1_100_000, '2026-10-28')

    await evaluateBudgetAlerts(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([
      expect.objectContaining({
        kind: 'budget_exceeded',
        dedupeKey: `budget-over:${budgetId}:2026-10`,
      }),
    ])
    expect(await firstBody(h)).toContain('October 2026')
  })

  it('budget_created_after_the_month_ended_skips_it', async () => {
    const h = await home()
    await addBudget(h, 1_000_000, { createdAt: '2026-11-02T10:00:00+05:30' })
    await addLine(h, 1_100_000, '2026-10-28')

    await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])

    await sql`update finance_budgets set created_at = '2026-10-31T23:30:00+05:30' where tenant_id = ${h.tenant.id}`
    await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(await kindsOf(h)).toEqual(['budget_exceeded'])
  })

  it('older_months_never_alert', async () => {
    const h = await home()
    await addBudget(h, 1_000_000)
    await addLine(h, 5_000_000, '2026-09-28')

    await evaluateBudgetAlerts(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([])
  })

  it('names_the_person_of_a_personal_budget', async () => {
    const h = await home()
    await addBudget(h, 1_000_000, { memberId: h.memberId })
    const id = await addLine(h, 900_000, '2026-11-05')
    await sql`update finance_transactions set member_id = ${h.memberId} where id = ${id}`

    await evaluateBudgetAlerts(h.tenant.id, NOW)

    expect(await firstBody(h)).toContain('Food delivery · Test Person B: ₹9,000 of ₹10,000')
  })

  it('notice_has_no_merchant', async () => {
    const h = await home()
    await addBudget(h, 1_000_000)
    await addLine(h, 1_200_000, '2026-11-05')

    await evaluateBudgetAlerts(h.tenant.id, NOW)

    const notices = await noticesOf(h)
    const mails = notices.map((data) => JSON.stringify(data))
    expect(mails.length).toBeGreaterThan(0)
    for (const text of mails) expect(text).not.toMatch(/FAKESHOP/i)
    const [row] = await sql<
      { details: unknown }[]
    >`select details from finance_alerts where tenant_id = ${h.tenant.id}`
    expect(JSON.stringify(row?.details)).not.toMatch(/FAKESHOP/i)
  })
})

describe('spend target alerts', () => {
  it('behind_once_per_month', async () => {
    const h = await home()
    const targetId = await addTarget(h, 1_200_000, '2026-04-01', '2027-03-31')
    await addLine(h, 100_000, '2026-05-10', { card: true })

    await evaluateBudgetAlerts(h.tenant.id, NOW)
    await evaluateBudgetAlerts(h.tenant.id, ist('2026-11-29T08:00'))
    expect(await alertsOf(h)).toEqual([
      expect.objectContaining({
        kind: 'spend_target_behind',
        dedupeKey: `target-behind:${targetId}:2026-11`,
        isEmailed: true,
      }),
    ])
    await evaluateBudgetAlerts(h.tenant.id, ist('2026-12-01T08:00'))

    expect(await keysOf(h)).toEqual([
      `target-behind:${targetId}:2026-11`,
      `target-behind:${targetId}:2026-12`,
    ])
    const behind = await noticesOfType(h, 'finance_spend_target_behind')
    const notice = behind[0]
    expect(notice?.body).toMatch(
      /^Test card target: ₹1,000 of ₹12,000\. Needs ₹\d[\d,.]*\/month to 31 March 2027; recent pace ₹0\/month\./
    )
    expect(notice?.email).toBeDefined()
  })

  it('reached_once', async () => {
    const h = await home()
    const targetId = await addTarget(h, 1_000_000, '2026-04-01', '2027-03-31')
    await addLine(h, 1_000_000, '2026-05-10', { card: true })

    await evaluateBudgetAlerts(h.tenant.id, NOW)
    await evaluateBudgetAlerts(h.tenant.id, ist('2026-12-15T08:00'))

    expect(await alertsOf(h)).toEqual([
      expect.objectContaining({
        kind: 'spend_target_reached',
        dedupeKey: `target-reached:${targetId}`,
        isEmailed: false,
      }),
    ])
    const notices = await noticesOfType(h, 'finance_spend_target_reached')
    expect(notices).toHaveLength(2)
    expect(notices[0]?.body).toContain('Test card target: ₹10,000 reached.')
  })

  it('no_behind_alert_without_statement_data_in_the_period', async () => {
    const h = await home()
    await addTarget(h, 1_200_000, '2026-04-01', '2027-03-31')
    // The card has no imported statement at all.
    await sql`delete from finance_statements where id = ${h.cardStatementId}`

    await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])

    // A statement that ends before the period starts still leaves it without data.
    await sql`
      insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_end)
      values (${h.tenant.id}, ${h.cardId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', '2026-03-20')`
    await evaluateBudgetAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
  })

  it('no_alert_outside_period', async () => {
    const h = await home()
    await addTarget(h, 1_200_000, '2027-01-01', '2027-03-31')
    await addTarget(h, 1_200_000, '2026-01-01', '2026-03-31')

    await evaluateBudgetAlerts(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([])
  })
})

describe('triggers', () => {
  it('reconcile_pass_triggers_evaluation', async () => {
    const h = await home()
    await addBudget(h, 1_000_000)
    const day = new Date().toISOString().slice(0, 10)
    await addLine(h, 1_200_000, day)

    await reconcileQuietly(h.tenant.id, undefined, { useAi: false })

    // The pass also reads the line as a payment to a new merchant.
    const kinds = await kindsOf(h)
    expect(kinds.filter((kind) => kind.startsWith('budget'))).toEqual(['budget_exceeded'])
  })

  it('daily_run_visits_households_with_budgets', async () => {
    const h = await home()
    await addBudget(h, 1_000_000)
    await addLine(h, 1_200_000, '2026-11-05')

    const run = await runBudgetAlerts(NOW)

    expect(run.households).toBeGreaterThanOrEqual(1)
    expect(await kindsOf(h)).toEqual(['budget_exceeded'])
  })
})
