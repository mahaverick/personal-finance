/**
 * @file The unusual-transaction alert against the real database and
 * notification queue with a fixed clock: a debit at or above the large
 * setting alerts in-app and by email, a debit at or above the new-merchant
 * setting to a merchant unseen in the prior 365 days alerts in-app only, and
 * one that is both is one large alert. Only the daily run judges, and only
 * lines imported 3 to 10 days before and posted within 60 days of today.
 * Credits, transfer, card-payment, refund, interest and fee lines, and lines
 * of a confirmed outflow item never alert; a merchant is new only on an
 * account with 90 days of history. The merchant is compared normalised, the
 * settings read when the alert is decided, and one alert is kept per line.
 * Fixtures are synthetic.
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
import { matchTransfers } from '@/services/finance/transfer-matching.service'
import {
  evaluateUnusualTransactions,
  runUnusualTransactionAlerts,
} from '@/services/finance/unusual-transaction-alert.service'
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
let maskCounter = 0

const TODAY = '2027-03-28'
const NOW = new Date(`${TODAY}T10:00:00+05:30`)
const LARGE = 5_000_000
const NEW_MERCHANT = 1_000_000
const DAY_MS = 86_400_000

/**
 * The test clock moved by whole days.
 * @param days - Days after `NOW` (negative for before).
 * @returns The instant.
 */
function at(days: number): Date {
  return new Date(NOW.getTime() + days * DAY_MS)
}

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
 * A household of two with a savings account and a statement.
 */
interface Home {
  tenant: Tenant
  owner: User
  partner: User
  accountId: string
  statementId: string
}

/**
 * A household with an owner and an editor, one account and one statement.
 * @returns The household.
 */
async function home(options: { anchor?: boolean } = {}): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const partner = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Unusual Home',
    slug: `unusual-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  await membershipRepository.create({ userId: partner.id, tenantId: tenant.id, role: 'editor' })
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Salary account', ${String(3000 + (maskCounter += 1))}) returning id`
  const [statement] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_start, period_end)
    values (${tenant.id}, ${account!.id}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1,
            'imported', ${addDays(TODAY, -400)}, ${TODAY}) returning id`
  const made = { tenant, owner, partner, accountId: account!.id, statementId: statement!.id }
  // Old history, so a new merchant can be told from a household that has only just begun.
  if (options.anchor !== false) {
    await addLine(made, { daysAgo: 500, merchant: 'ANCHOR', amountMinor: 100 })
  }
  return made
}

/**
 * Add a line to the household's account.
 * @param h - The household.
 * @param line - The line.
 * @param line.daysAgo - How many days before the base day it was posted.
 * @param line.merchant - The merchant as stored.
 * @param line.amountMinor - Paise.
 * @param line.direction - Debit by default.
 * @param line.flags - Flags, none by default.
 * @param line.fingerprint - The line's fingerprint; a fresh one by default.
 * @param line.importedDaysAgo - How many days before the clock it was imported; 4 by default.
 * @param line.accountId - Its account; the household's account by default.
 * @param clock - The base: its Asia/Kolkata day for `daysAgo`, its instant for `importedDaysAgo`. The test clock by default.
 * @returns The line's id.
 */
async function addLine(
  h: Home,
  line: {
    daysAgo: number
    merchant: string
    amountMinor: number
    direction?: 'debit' | 'credit'
    flags?: string[]
    fingerprint?: string
    importedDaysAgo?: number
    accountId?: string
  },
  clock: Date = NOW
): Promise<string> {
  const base = isoDayInZone(clock, FINANCE_ALERT_TIME_ZONE)
  const importedAt = new Date(clock.getTime() - (line.importedDaysAgo ?? 4) * DAY_MS)
  const [row] = await sql<{ id: string }[]>`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, flags, fingerprint, created_at)
    values (${h.tenant.id}, ${line.accountId ?? h.accountId}, ${h.statementId}, ${addDays(base, -line.daysAgo)}, ${line.merchant},
            ${line.merchant}, ${line.amountMinor}, ${line.direction ?? 'debit'}, ${line.flags ?? []}::text[],
            ${line.fingerprint ?? randomUUID().replaceAll('-', '').repeat(2)}, ${importedAt.toISOString()}::timestamptz) returning id`
  return row!.id
}

/**
 * Add an account to the household.
 * @param h - The household.
 * @param kind - The account kind.
 * @param name - Its name.
 * @returns Its id.
 */
async function addAccount(h: Home, kind: string, name: string): Promise<string> {
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${h.tenant.id}, 'hdfc', ${kind}, ${name}, ${String(3000 + (maskCounter += 1))}) returning id`
  return account!.id
}

/**
 * A confirmed monthly outflow item on the household's account.
 * @param h - The household.
 * @param item - The item.
 * @param item.amountMinor - Paise.
 * @param item.day - Its day of the month.
 * @param item.matchMerchant - The merchant it matches, or null.
 */
async function addConfirmedOutflow(
  h: Home,
  item: { amountMinor: number; day: number; matchMerchant: string | null }
): Promise<void> {
  await itemRepository.insert({
    tenantId: h.tenant.id,
    accountId: h.accountId,
    name: 'TEST RENT',
    direction: 'outflow',
    amountMinor: item.amountMinor,
    schedule: { kind: 'monthly', day: item.day },
    startsOn: '2026-01-01',
    endsOn: null,
    categoryId: null,
    matchMerchant: item.matchMerchant,
    source: 'user',
    status: 'confirmed',
    createdByUserId: null,
  })
}

/**
 * The household's alert rows.
 * @param h - The household.
 * @returns Kind, key, account and delivery.
 */
async function alertsOf(
  h: Home
): Promise<{ kind: string; dedupeKey: string; accountId: string | null; isEmailed: boolean }[]> {
  // The key holds the line's account and fingerprint; show it as the line's id.
  return sql`
    select f.kind, 'unusual:' || t.id as "dedupeKey", f.account_id as "accountId", f.is_emailed as "isEmailed"
    from finance_alerts f
    join finance_transactions t on t.tenant_id = f.tenant_id
      and f.dedupe_key = 'unusual:' || t.account_id || ':' || left(t.fingerprint, 32)
    where f.tenant_id = ${h.tenant.id} order by t.id`
}

/**
 * The dedupe keys of the household's alerts.
 * @param h - The household.
 * @returns The keys, in order.
 */
async function keysOf(h: Home): Promise<string[]> {
  const alerts = await alertsOf(h)
  return alerts.map((row) => row.dedupeKey)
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

describe('unusual transaction alert', () => {
  it('large_debit_alerts_and_emails', async () => {
    const h = await home()
    const id = await addLine(h, { daysAgo: 2, merchant: 'FAKESHOP', amountMinor: LARGE })
    // The merchant has been seen before, so only the size makes this unusual.
    await addLine(h, { daysAgo: 100, merchant: 'FAKESHOP', amountMinor: 1000 })
    await addLine(h, { daysAgo: 3, merchant: 'FAKESHOP', amountMinor: LARGE - 1 })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([
      {
        kind: 'unusual_transaction',
        dedupeKey: `unusual:${id}`,
        accountId: h.accountId,
        isEmailed: true,
      },
    ])
    const notices = await noticesOf(h)
    expect(notices).toHaveLength(2)
    expect(notices.every((notice) => notice.type === 'finance_unusual_transaction')).toBe(true)
    expect(notices.every((notice) => notice.email !== undefined)).toBe(true)
    // The web links the notice to the household's Transactions by this slug.
    expect(notices.every((notice) => notice.metadata?.slug === h.tenant.slug)).toBe(true)
  })

  it('new_merchant_in_app_only', async () => {
    const h = await home()
    const id = await addLine(h, { daysAgo: 1, merchant: 'FAKESHOP', amountMinor: NEW_MERCHANT })
    // Below the new-merchant amount: never alerts.
    await addLine(h, { daysAgo: 1, merchant: 'OTHERSHOP', amountMinor: NEW_MERCHANT - 1 })
    // Seen 364 days before: not new.
    await addLine(h, { daysAgo: 365, merchant: 'KNOWNSHOP', amountMinor: 100 })
    await addLine(h, { daysAgo: 1, merchant: 'KNOWNSHOP', amountMinor: NEW_MERCHANT })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([
      {
        kind: 'unusual_transaction',
        dedupeKey: `unusual:${id}`,
        accountId: h.accountId,
        isEmailed: false,
      },
    ])
    const notices = await noticesOf(h)
    expect(notices).toHaveLength(2)
    expect(notices.every((notice) => notice.email === undefined)).toBe(true)
    expect(notices[0]?.body).toContain('to a new merchant.')
  })

  it('merchant_last_seen_over_365_days_ago_is_new', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 366, merchant: 'FAKESHOP', amountMinor: 100 })
    const id = await addLine(h, { daysAgo: 0, merchant: 'FAKESHOP', amountMinor: NEW_MERCHANT })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await keysOf(h)).toEqual([`unusual:${id}`])
  })

  it('both_is_one_large_alert', async () => {
    const h = await home()
    const id = await addLine(h, { daysAgo: 1, merchant: 'FAKESHOP', amountMinor: LARGE + 100 })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([
      {
        kind: 'unusual_transaction',
        dedupeKey: `unusual:${id}`,
        accountId: h.accountId,
        isEmailed: true,
      },
    ])
    const notices = await noticesOf(h)
    expect(notices).toHaveLength(2)
    expect(notices[0]?.body).toContain('is larger than usual.')
  })

  it('statement_delete_and_reimport_does_not_alert_again', async () => {
    const h = await home()
    const fingerprint = randomUUID().replaceAll('-', '').repeat(2)
    await addLine(h, { daysAgo: 1, merchant: 'FAKESHOP', amountMinor: LARGE, fingerprint })
    await addLine(h, {
      daysAgo: 1,
      merchant: 'NEWSHOP',
      amountMinor: NEW_MERCHANT,
      fingerprint: fingerprint.split('').toReversed().join(''),
    })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await alertsOf(h)).toHaveLength(2)
    expect(await noticesOf(h)).toHaveLength(4)

    // Delete the statement, taking its lines and so the merchant's history, and import it again.
    await sql`delete from finance_statements where id = ${h.statementId}`
    const [statement] = await sql<{ id: string }[]>`
      insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_start, period_end)
      values (${h.tenant.id}, ${h.accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', ${addDays(TODAY, -400)}, ${TODAY}) returning id`
    const again = { ...h, statementId: statement!.id }
    await addLine(again, { daysAgo: 500, merchant: 'ANCHOR', amountMinor: 100 })
    await addLine(again, { daysAgo: 1, merchant: 'FAKESHOP', amountMinor: LARGE, fingerprint })
    await addLine(again, {
      daysAgo: 1,
      merchant: 'NEWSHOP',
      amountMinor: NEW_MERCHANT,
      fingerprint: fingerprint.split('').toReversed().join(''),
    })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    await runUnusualTransactionAlerts(NOW)

    const [count] = await sql<
      { n: number }[]
    >`select count(*)::int as n from finance_alerts where tenant_id = ${h.tenant.id}`
    expect(count?.n).toBe(2)
    expect(await noticesOf(h)).toHaveLength(4)
  })

  it('no_new_merchant_alerts_without_90_days_of_history', async () => {
    const h = await home({ anchor: false })
    await addLine(h, { daysAgo: 89, merchant: 'OLDSHOP', amountMinor: 100 })
    const earlier = await addLine(h, { daysAgo: 1, merchant: 'NEWSHOP', amountMinor: NEW_MERCHANT })
    const large = await addLine(h, { daysAgo: 1, merchant: 'BIGSHOP', amountMinor: LARGE })

    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await keysOf(h)).toEqual([`unusual:${large}`])

    // History reaching back exactly 90 days makes a new merchant count.
    await addLine(h, { daysAgo: 91, merchant: 'OLDSHOP', amountMinor: 100 })
    const fresh = await addLine(h, { daysAgo: 1, merchant: 'OTHERSHOP', amountMinor: NEW_MERCHANT })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(new Set(await keysOf(h))).toEqual(
      new Set([`unusual:${large}`, `unusual:${earlier}`, `unusual:${fresh}`])
    )
  })

  it('backfill_is_quiet', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 61, merchant: 'FAKESHOP', amountMinor: LARGE * 2 })
    await addLine(h, { daysAgo: 200, merchant: 'FAKESHOP', amountMinor: LARGE * 2 })
    const edge = await addLine(h, { daysAgo: 60, merchant: 'EDGESHOP', amountMinor: LARGE })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(await keysOf(h)).toEqual([`unusual:${edge}`])
  })

  it('judges_lines_imported_3_to_10_days_ago', async () => {
    const h = await home()
    const two = await addLine(h, {
      daysAgo: 2,
      merchant: 'SHOP TWO',
      amountMinor: LARGE,
      importedDaysAgo: 2,
    })
    const three = await addLine(h, {
      daysAgo: 3,
      merchant: 'SHOP THREE',
      amountMinor: LARGE,
      importedDaysAgo: 3,
    })
    const ten = await addLine(h, {
      daysAgo: 10,
      merchant: 'SHOP TEN',
      amountMinor: LARGE,
      importedDaysAgo: 10,
    })
    await addLine(h, {
      daysAgo: 11,
      merchant: 'SHOP ELEVEN',
      amountMinor: LARGE,
      importedDaysAgo: 11,
    })

    await runUnusualTransactionAlerts(NOW)
    expect(new Set(await keysOf(h))).toEqual(new Set([`unusual:${three}`, `unusual:${ten}`]))

    // A day later the line imported two days ago is judged; the eleven-day one never is.
    await runUnusualTransactionAlerts(at(1))
    expect(new Set(await keysOf(h))).toEqual(
      new Set([`unusual:${two}`, `unusual:${three}`, `unusual:${ten}`])
    )
  })

  it('judges_an_old_line_imported_recently', async () => {
    const h = await home()
    const id = await addLine(h, { daysAgo: 50, merchant: 'FAKESHOP', amountMinor: LARGE })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await keysOf(h)).toEqual([`unusual:${id}`])
  })

  it('lowering_a_setting_does_not_reach_old_imports', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 100, merchant: 'FAKESHOP', amountMinor: 100 })
    await addLine(h, {
      daysAgo: 12,
      merchant: 'FAKESHOP',
      amountMinor: 3_000_000,
      importedDaysAgo: 11,
    })
    const recent = await addLine(h, { daysAgo: 5, merchant: 'FAKESHOP', amountMinor: 3_000_000 })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])

    await sql`update finance_settings set large_transaction_minor = 2000000 where tenant_id = ${h.tenant.id}`
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await keysOf(h)).toEqual([`unusual:${recent}`])
  })

  it('own_transfer_paired_within_3_days_never_alerts', async () => {
    const h = await home()
    const other = await addAccount(h, 'savings', 'Spare account')
    await addLine(h, { daysAgo: 4, merchant: 'NEFT OWN', amountMinor: LARGE, importedDaysAgo: 4 })
    // Two days after the import nothing is judged yet.
    await evaluateUnusualTransactions(h.tenant.id, at(-2))
    expect(await alertsOf(h)).toEqual([])

    // The other account's statement arrives and the two legs pair.
    await addLine(h, {
      daysAgo: 4,
      merchant: 'NEFT OWN',
      amountMinor: LARGE,
      direction: 'credit',
      importedDaysAgo: 2,
      accountId: other,
    })
    await matchTransfers(h.tenant.id)
    await runUnusualTransactionAlerts(NOW)

    expect(await alertsOf(h)).toEqual([])
  })

  it('new_merchant_needs_history_on_its_own_account', async () => {
    // A year of savings history, and a card added a month ago.
    const h = await home()
    await addLine(h, { daysAgo: 365, merchant: 'GROCER', amountMinor: 100 })
    const card = await addAccount(h, 'credit_card', 'Card A')
    await addLine(h, { daysAgo: 30, merchant: 'CAFE', amountMinor: 100, accountId: card })
    await addLine(h, {
      daysAgo: 1,
      merchant: 'NEWSHOP',
      amountMinor: NEW_MERCHANT,
      accountId: card,
    })
    const savings = await addLine(h, {
      daysAgo: 1,
      merchant: 'OTHERSHOP',
      amountMinor: NEW_MERCHANT,
    })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(await keysOf(h)).toEqual([`unusual:${savings}`])
  })

  it('confirmed_outflow_item_lines_never_alert', async () => {
    const h = await home()
    // A rent item naming its merchant, and one matched by amount near its day (the 5th).
    await addConfirmedOutflow(h, {
      amountMinor: 6_000_000,
      day: 20,
      matchMerchant: 'Fake Landlord',
    })
    await addConfirmedOutflow(h, { amountMinor: 6_000_000, day: 5, matchMerchant: 'SOMEONE ELSE' })
    await addLine(h, { daysAgo: 30, merchant: 'FAKE  LANDLORD', amountMinor: 6_000_000 })
    // 2027-03-07: two days after the 5th, 10% over the amount.
    await addLine(h, { daysAgo: 21, merchant: 'NEFT RENT', amountMinor: 6_600_000 })
    // Near the 5th but 12% over: not the item.
    const over = await addLine(h, { daysAgo: 21, merchant: 'NEFT MORE', amountMinor: 6_720_000 })
    // The amount, but 8 days from the 5th and 7 from the 20th: not an item's.
    const far = await addLine(h, { daysAgo: 15, merchant: 'NEFT LATER', amountMinor: 6_000_000 })
    // The same rent on another account: not this account's item.
    const other = await addAccount(h, 'savings', 'Spare account')
    const elsewhere = await addLine(h, {
      daysAgo: 30,
      merchant: 'FAKE LANDLORD',
      amountMinor: 6_000_000,
      accountId: other,
    })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(new Set(await keysOf(h))).toEqual(
      new Set([`unusual:${over}`, `unusual:${far}`, `unusual:${elsewhere}`])
    )
  })

  it('same_day_new_merchant_alerts_once', async () => {
    const h = await home()
    const first = await addLine(h, { daysAgo: 2, merchant: 'NEWSHOP', amountMinor: NEW_MERCHANT })
    await addLine(h, { daysAgo: 2, merchant: 'newshop', amountMinor: NEW_MERCHANT * 2 })

    await runUnusualTransactionAlerts(NOW)
    await runUnusualTransactionAlerts(at(1))

    expect(await keysOf(h)).toEqual([`unusual:${first}`])
    expect(await noticesOf(h)).toHaveLength(2)
  })

  it('excluded_flags_never_alert', async () => {
    const h = await home()
    for (const flag of ['transfer', 'card_payment', 'refund', 'interest', 'fee']) {
      await addLine(h, {
        daysAgo: 1,
        merchant: `SHOP ${flag}`,
        amountMinor: LARGE * 2,
        flags: [flag],
      })
    }
    const fx = await addLine(h, {
      daysAgo: 1,
      merchant: 'FXSHOP',
      amountMinor: LARGE,
      flags: ['fx'],
    })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(await keysOf(h)).toEqual([`unusual:${fx}`])
  })

  it('credits_never_alert', async () => {
    const h = await home()
    await addLine(h, {
      daysAgo: 1,
      merchant: 'FAKESHOP',
      amountMinor: LARGE * 3,
      direction: 'credit',
    })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
    expect(await noticesOf(h)).toEqual([])
  })

  it('deleted_account_never_alerts', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 1, merchant: 'FAKESHOP', amountMinor: LARGE })
    await sql`update finance_accounts set deleted_at = now() where id = ${h.accountId}`
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])
  })

  it('merchant_normalised', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 40, merchant: 'fakeshop   order', amountMinor: 100 })
    await addLine(h, { daysAgo: 1, merchant: 'FAKESHOP ORDER', amountMinor: NEW_MERCHANT })
    await addLine(h, { daysAgo: 50, merchant: 'Cafe  Rio', amountMinor: 100 })
    await addLine(h, { daysAgo: 1, merchant: ' CAFE RIO ', amountMinor: NEW_MERCHANT })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    expect(await alertsOf(h)).toEqual([])
  })

  it('uses_current_settings', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 100, merchant: 'FAKESHOP', amountMinor: 100 })
    const first = await addLine(h, { daysAgo: 2, merchant: 'FAKESHOP', amountMinor: 3_000_000 })
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await alertsOf(h)).toEqual([])

    await sql`update finance_settings set large_transaction_minor = 2000000, new_merchant_minor = 1000000 where tenant_id = ${h.tenant.id}`
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await keysOf(h)).toEqual([`unusual:${first}`])

    // Raising the setting afterwards leaves the recorded alert alone.
    await sql`update finance_settings set large_transaction_minor = 9000000 where tenant_id = ${h.tenant.id}`
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    expect(await alertsOf(h)).toHaveLength(1)
  })

  it('dedupes_on_rerun', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 1, merchant: 'FAKESHOP', amountMinor: LARGE })

    await evaluateUnusualTransactions(h.tenant.id, NOW)
    await evaluateUnusualTransactions(h.tenant.id, NOW)
    await runUnusualTransactionAlerts(NOW)
    await runUnusualTransactionAlerts(new Date(`${addDays(TODAY, 1)}T10:00:00+05:30`))

    expect(await alertsOf(h)).toHaveLength(1)
    expect(await noticesOf(h)).toHaveLength(2)
  })

  it('copy_without_merchants', async () => {
    const h = await home()
    await addLine(h, { daysAgo: 3, merchant: 'FAKESHOP', amountMinor: 7_500_000 })

    await evaluateUnusualTransactions(h.tenant.id, NOW)

    const notices = await noticesOf(h)
    expect(notices).toHaveLength(2)
    expect(notices[0]?.title).toBe('Unusual payment')
    expect(notices[0]?.body).toBe(
      'Salary account: a ₹75,000 payment on 25 March 2027 is larger than usual. Check it on the Transactions page.'
    )
    expect(JSON.stringify(notices)).not.toContain('FAKESHOP')
    const variables = notices[0]?.email?.variables as unknown as FinanceCardAlertVariables
    const rendered = renderFinanceCardAlertTemplate(variables)
    expect(rendered.text).toContain('to see your transactions.')
    expect(rendered.text).not.toContain('FAKESHOP')
  })

  it('reconcile_pass_never_judges', async () => {
    const now = new Date()
    const h = await home()
    await addLine(
      h,
      { daysAgo: 0, merchant: 'SHOP A', amountMinor: LARGE, importedDaysAgo: 0 },
      now
    )

    await reconcileQuietly(h.tenant.id, undefined, { useAi: false })
    expect(await alertsOf(h)).toEqual([])

    // The daily run three days on judges it.
    await runUnusualTransactionAlerts(new Date(now.getTime() + 3 * DAY_MS))
    expect(await alertsOf(h)).toHaveLength(1)
  })
})
