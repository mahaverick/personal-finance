/**
 * @file The statement-overdue alert against the real database and
 * notification queue with a fixed clock: a card is overdue 39 days after its
 * latest statement ends (not 37), every other kind after the household's
 * setting; an account with no statement, a removed account or a statement
 * that is not imported never alerts; one alert per account and month, even
 * when the daily run repeats. The notice names the account and a day, never a
 * merchant. Fixtures are synthetic.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import type { NotificationJobData } from '@/jobs/notification.job'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { getSettings } from '@/services/finance/settings.service'
import {
  evaluateStatementOverdueAlerts,
  overdueAccounts,
  runStatementOverdueAlerts,
} from '@/services/finance/statement-overdue-alert.service'
import { closeQueue, getEmailQueue, getNotificationQueue } from '@/services/queue.service'
import {
  renderFinanceCardAlertTemplate,
  type FinanceCardAlertVariables,
} from '@/templates/email/finance-card-alert.template'
import { addDays } from '@/utilities/finance-schedule.utilities'
import { truncateAuditLogs } from '../../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'
import { queuedJobs } from '../../../helpers/queue-jobs'

const tenantRepository = new TenantRepository()
const membershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []
let maskCounter = 0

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
 * A household of two.
 */
interface Home {
  tenant: Tenant
  owner: User
  partner: User
}

/**
 * A household with an owner and an editor.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const partner = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Overdue Home',
    slug: `overdue-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  await membershipRepository.create({ userId: partner.id, tenantId: tenant.id, role: 'editor' })
  return { tenant, owner, partner }
}

/**
 * Add an account of a kind.
 * @param h - The household.
 * @param kind - The account kind.
 * @param name - The account name.
 * @returns The account id.
 */
async function addAccount(h: Home, kind: string, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${h.tenant.id}, 'hdfc', ${kind}, ${name}, ${String(2000 + (maskCounter += 1))}) returning id`
  return row!.id
}

/**
 * Add a statement ending on a day.
 * @param h - The household.
 * @param accountId - The account.
 * @param periodEnd - The statement's last day.
 * @param status - Its status.
 */
async function addStatement(
  h: Home,
  accountId: string,
  periodEnd: string,
  status = 'imported'
): Promise<void> {
  await sql`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_start, period_end)
    values (${h.tenant.id}, ${accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1,
            ${status}, ${addDays(periodEnd, -30)}, ${periodEnd})`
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

describe('statement overdue alert', () => {
  it('card_overdue_after_38_days', async () => {
    const quiet = await home()
    const quietCard = await addAccount(quiet, 'credit_card', 'Card A')
    await addStatement(quiet, quietCard, addDays(TODAY, -37))
    const edge = await home()
    const edgeCard = await addAccount(edge, 'credit_card', 'Card A')
    await addStatement(edge, edgeCard, addDays(TODAY, -38))
    const late = await home()
    const lateCard = await addAccount(late, 'credit_card', 'Card A')
    await addStatement(late, lateCard, addDays(TODAY, -39))

    expect(await overdueAccounts(quiet.tenant.id, TODAY)).toEqual([])
    expect(await overdueAccounts(edge.tenant.id, TODAY)).toEqual([])
    expect(await overdueAccounts(late.tenant.id, TODAY)).toEqual([
      {
        accountId: lateCard,
        name: 'Card A',
        kind: 'credit_card',
        latestPeriodEnd: addDays(TODAY, -39),
        dueSince: TODAY,
      },
    ])
    await evaluateStatementOverdueAlerts(late.tenant.id, NOW)
    expect(await alertsOf(late)).toEqual([
      {
        kind: 'statement_overdue',
        dedupeKey: `statement-overdue:${lateCard}:2027-03`,
        accountId: lateCard,
        isEmailed: true,
      },
    ])
    await evaluateStatementOverdueAlerts(quiet.tenant.id, NOW)
    expect(await alertsOf(quiet)).toEqual([])
  })

  it('savings_uses_setting_days', async () => {
    const h = await home()
    const savings = await addAccount(h, 'savings', 'Salary account')
    await addStatement(h, savings, addDays(TODAY, -41))
    // The default is 40 days: 41 days is overdue.
    expect(await overdueAccounts(h.tenant.id, TODAY)).toHaveLength(1)
    await sql`update finance_settings set statement_overdue_days = 60 where tenant_id = ${h.tenant.id}`
    expect(await overdueAccounts(h.tenant.id, TODAY)).toEqual([])
    await sql`update finance_settings set statement_overdue_days = 20 where tenant_id = ${h.tenant.id}`
    expect(await overdueAccounts(h.tenant.id, TODAY)).toHaveLength(1)
  })

  it('only_savings_and_cards_are_overdue', async () => {
    const h = await home()
    for (const kind of ['prepaid', 'broker', 'loan', 'other']) {
      const account = await addAccount(h, kind, `Old ${kind}`)
      await addStatement(h, account, addDays(TODAY, -200))
    }
    expect(await overdueAccounts(h.tenant.id, TODAY)).toEqual([])
    await evaluateStatementOverdueAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
  })

  it('reminders_off_never_overdue', async () => {
    const h = await home()
    const card = await addAccount(h, 'credit_card', 'Card A')
    await addStatement(h, card, addDays(TODAY, -90))
    const savings = await addAccount(h, 'savings', 'Salary account')
    await addStatement(h, savings, addDays(TODAY, -90))
    await sql`update finance_accounts set statement_reminders_enabled = false where tenant_id = ${h.tenant.id}`

    expect(await overdueAccounts(h.tenant.id, TODAY)).toEqual([])
    await evaluateStatementOverdueAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
    expect(await noticesOf(h)).toEqual([])

    // Turned back on, the savings account is overdue again.
    await sql`update finance_accounts set statement_reminders_enabled = true where id = ${savings}`
    const again = await overdueAccounts(h.tenant.id, TODAY)
    expect(again.map((row) => row.accountId)).toEqual([savings])
  })

  it('reads_defaults_on_first_use', async () => {
    const h = await home()
    const settings = await getSettings(h.tenant.id)
    expect(settings).toMatchObject({
      tenantId: h.tenant.id,
      largeTransactionMinor: 5_000_000,
      newMerchantMinor: 1_000_000,
      statementOverdueDays: 40,
    })
  })

  it('no_statements_never_overdue', async () => {
    const h = await home()
    await addAccount(h, 'credit_card', 'Card A')
    await addAccount(h, 'savings', 'Salary account')
    // A statement still being read or one that failed is not an imported one.
    const failing = await addAccount(h, 'savings', 'Joint account')
    await addStatement(h, failing, addDays(TODAY, -200), 'failed')
    await addStatement(h, failing, addDays(TODAY, -100), 'queued')

    expect(await overdueAccounts(h.tenant.id, TODAY)).toEqual([])
    await evaluateStatementOverdueAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
    expect(await noticesOf(h)).toEqual([])
  })

  it('counts_needs_review_and_uses_the_latest_statement', async () => {
    const h = await home()
    const savings = await addAccount(h, 'savings', 'Salary account')
    await addStatement(h, savings, addDays(TODAY, -300))
    await addStatement(h, savings, addDays(TODAY, -10), 'needs_review')
    expect(await overdueAccounts(h.tenant.id, TODAY)).toEqual([])
  })

  it('deleted_account_ignored', async () => {
    const h = await home()
    const card = await addAccount(h, 'credit_card', 'Card A')
    await addStatement(h, card, addDays(TODAY, -90))
    await sql`update finance_accounts set deleted_at = now() where id = ${card}`
    expect(await overdueAccounts(h.tenant.id, TODAY)).toEqual([])
    await evaluateStatementOverdueAlerts(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
  })

  it('once_per_account_per_month', async () => {
    const h = await home()
    const card = await addAccount(h, 'credit_card', 'Card A')
    await addStatement(h, card, addDays(TODAY, -60))

    await evaluateStatementOverdueAlerts(h.tenant.id, NOW)
    await evaluateStatementOverdueAlerts(h.tenant.id, NOW)
    await runStatementOverdueAlerts(NOW)
    await runStatementOverdueAlerts(new Date(`${addDays(TODAY, 1)}T10:00:00+05:30`))

    expect(await alertsOf(h)).toHaveLength(1)
    expect(await noticesOf(h)).toHaveLength(2)
    // A new month is a new alert.
    await evaluateStatementOverdueAlerts(h.tenant.id, new Date('2027-04-02T10:00:00+05:30'))
    expect(await alertsOf(h)).toHaveLength(2)
  })

  it('copy_without_merchants', async () => {
    const h = await home()
    const card = await addAccount(h, 'credit_card', 'Card A')
    await addStatement(h, card, '2027-01-20')
    await sql`
      insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint)
      select ${h.tenant.id}, ${card}, id, '2027-01-10', 'FAKESHOP ORDER', 'FAKESHOP', 120000, 'debit', ${randomUUID().replaceAll('-', '').repeat(2)}
      from finance_statements where tenant_id = ${h.tenant.id}`

    await evaluateStatementOverdueAlerts(h.tenant.id, NOW)

    const notices = await noticesOf(h)
    expect(notices).toHaveLength(2)
    expect(notices.every((notice) => notice.type === 'finance_statement_overdue')).toBe(true)
    expect(notices[0]?.title).toBe('Statement overdue')
    expect(notices[0]?.body).toBe(
      'Card A: the latest statement ends 20 January 2027. Upload a newer one to keep budgets and the forecast up to date.'
    )
    expect(JSON.stringify(notices)).not.toContain('FAKESHOP')
    const variables = notices[0]?.email?.variables as unknown as FinanceCardAlertVariables
    const rendered = renderFinanceCardAlertTemplate(variables)
    expect(rendered.text).toContain('to upload statements.')
    expect(rendered.html).toContain('to upload statements.')
    expect(rendered.text).not.toContain('FAKESHOP')
  })
})
