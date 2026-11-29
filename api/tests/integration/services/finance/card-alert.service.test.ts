/**
 * @file The card-bill alerts against the real database and notification
 * queue, with a fixed clock: interest charged, a bill not paid in full, a bill
 * larger than the paying account's balance and a bill due in five days each
 * fire once per statement (their `finance_alerts` row is the dedupe), reach
 * every member with an account in-app and by email, and only in-app for a
 * statement whose due date had passed. Days are counted in Asia/Kolkata. A
 * notice that could not be queued stays pending and the next run sends it.
 * Amounts are synthetic paise; no line text reaches a notice.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import * as notificationJob from '@/jobs/notification.job'
import type { NotificationJobData } from '@/jobs/notification.job'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { evaluateCardAlerts, runCardAlerts } from '@/services/finance/card-alert.service'
import { closeQueue, getEmailQueue, getNotificationQueue } from '@/services/queue.service'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'
import { processNotificationJob } from '@/workers/notification.worker'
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
  vi.restoreAllMocks()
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
 * A household of two with a savings account and a card it pays.
 */
interface Home {
  tenant: Tenant
  owner: User
  partner: User
  savingsId: string
  cardId: string
}

/**
 * A household: Asha (owner) and Ravi (editor), "Joint Savings" ••1234, and
 * "Regalia" ••2958 paid from it unless `paysFrom` is false.
 * @param options - Whether the card names its paying account.
 * @param options.paysFrom - False for a card with no paying account.
 * @returns The household.
 */
async function home(options: { paysFrom?: boolean } = {}): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const partner = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Alert Home',
    slug: `alert-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  await membershipRepository.create({ userId: partner.id, tenantId: tenant.id, role: 'editor' })
  const [savings] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'Joint Savings', '1234')
    returning id`
  const savingsId = savings?.id ?? ''
  const [card] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask, pays_from_account_id)
    values (${tenant.id}, 'hdfc', 'credit_card', 'Regalia', '2958',
            ${options.paysFrom === false ? null : savingsId})
    returning id`
  return { tenant, owner, partner, savingsId, cardId: card?.id ?? '' }
}

/**
 * What a synthetic card statement's summary holds.
 */
interface CardStatementOptions {
  periodStart: string
  periodEnd: string
  totalDueMinor: number
  dueDate: string | null
  financeChargesMinor?: number
  status?: string
}

/**
 * Add an imported card statement.
 * @param h - The household.
 * @param options - Its period and summary figures.
 * @returns The statement id.
 */
async function addCardStatement(h: Home, options: CardStatementOptions): Promise<string> {
  const summary = {
    previous_dues_minor: 0,
    payments_minor: 0,
    purchases_minor: options.totalDueMinor,
    finance_charges_minor: options.financeChargesMinor ?? 0,
    total_due_minor: options.totalDueMinor,
    minimum_due_minor: null,
    due_date: options.dueDate,
    credit_limit_minor: null,
    available_limit_minor: null,
  }
  return addStatement(h, h.cardId, options.periodStart, options.periodEnd, summary, options.status)
}

/**
 * Add a statement row.
 * @param h - The household.
 * @param accountId - The account.
 * @param periodStart - The first day.
 * @param periodEnd - The last day.
 * @param summary - The parser's summary.
 * @param status - The status, imported by default.
 * @returns The statement id.
 */
async function addStatement(
  h: Home,
  accountId: string,
  periodStart: string,
  periodEnd: string,
  summary: Record<string, unknown>,
  status = 'imported'
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_start, period_end, summary)
    values (${h.tenant.id}, ${accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1,
            ${status}, ${periodStart}, ${periodEnd}, ${JSON.stringify(summary)}::jsonb)
    returning id`
  return row?.id ?? ''
}

/**
 * One synthetic line.
 */
interface Line {
  accountId: string
  statementId: string
  postedOn: string
  amountMinor: number
  direction: 'debit' | 'credit'
  flags?: string[]
  balanceMinor?: number | null
  description?: string
  groupId?: string | null
}

/**
 * Add one synthetic line.
 * @param h - The household.
 * @param line - The line.
 */
async function addLine(h: Home, line: Line): Promise<void> {
  const description = line.description ?? 'SYNTHETIC LINE'
  await sql`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags, balance_minor, transfer_group_id)
    values (${h.tenant.id}, ${line.accountId}, ${line.statementId}, ${line.postedOn}, ${description},
            ${normaliseMerchant(description)}, ${line.amountMinor}, ${line.direction},
            ${randomUUID().replaceAll('-', '').repeat(2)}, ${line.flags ?? []}::text[], ${line.balanceMinor ?? null},
            ${line.groupId ?? null})`
}

/**
 * A payment into the card, flagged as a transfer.
 * @param h - The household.
 * @param statementId - The card statement that prints it.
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
    description: 'CREDIT CARD PAYMENT NETBANKING',
  })
}

/**
 * A savings statement of the paying account whose period ends on a day, so
 * its lines are known through that day.
 * @param h - The household.
 * @param periodEnd - The last day.
 * @returns The statement id.
 */
async function addSavingsStatement(h: Home, periodEnd: string): Promise<string> {
  return addStatement(h, h.savingsId, '2026-11-21', periodEnd, {
    opening_minor: 0,
    closing_minor: null,
  })
}

/**
 * A bill payment from the savings account, flagged `card_payment` as matching
 * flags one, in a transfer group when `groupId` is given.
 * @param h - The household.
 * @param statementId - The savings statement that prints it.
 * @param postedOn - The day.
 * @param amountMinor - The amount.
 * @param groupId - The transfer group shared with the card's credit, or null for an unpaired debit.
 * @param description - The narration; by default an HDFC BillPay to a card that names no card number.
 */
async function payFromSavings(
  h: Home,
  statementId: string,
  postedOn: string,
  amountMinor: number,
  groupId: string | null = null,
  description = 'IBBILLPAYDR-HDFCVI-400000XXXXXX0000'
): Promise<void> {
  await addLine(h, {
    accountId: h.savingsId,
    statementId,
    postedOn,
    amountMinor,
    direction: 'debit',
    flags: ['transfer', 'card_payment'],
    description,
    groupId,
  })
}

/**
 * A second card, "Millennia" ••8406, paid from the same savings account,
 * with its November bill due on 10 December.
 * @param h - The household.
 * @param totalDueMinor - Its bill.
 * @returns The card's account id.
 */
async function addSecondCard(h: Home, totalDueMinor: number): Promise<string> {
  const [card] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask, pays_from_account_id)
    values (${h.tenant.id}, 'hdfc', 'credit_card', 'Millennia', '8406', ${h.savingsId})
    returning id`
  const cardId = card?.id ?? ''
  await addStatement(h, cardId, '2026-10-21', '2026-11-20', {
    finance_charges_minor: 0,
    total_due_minor: totalDueMinor,
    due_date: '2026-12-10',
  })
  return cardId
}

/**
 * Give the savings account a latest known balance through one line.
 * @param h - The household.
 * @param postedOn - The day.
 * @param balanceMinor - The balance after the line.
 */
async function setSavingsBalance(h: Home, postedOn: string, balanceMinor: number): Promise<void> {
  const statementId = await addStatement(h, h.savingsId, '2026-11-01', postedOn, {
    opening_minor: 0,
    closing_minor: null,
  })
  await addLine(h, {
    accountId: h.savingsId,
    statementId,
    postedOn,
    amountMinor: 50_000,
    direction: 'debit',
    balanceMinor,
    description: 'UPI GROCER SECRETSHOP',
  })
}

/**
 * The household's alert rows.
 * @param h - The household.
 * @returns The rows, oldest first.
 */
async function alertsOf(h: Home) {
  return sql<
    {
      kind: string
      dedupeKey: string
      statementId: string | null
      isEmailed: boolean
      notifiedAt: string | null
    }[]
  >`
    select kind, dedupe_key as "dedupeKey", statement_id as "statementId",
           is_emailed as "isEmailed", notified_at as "notifiedAt"
    from finance_alerts where tenant_id = ${h.tenant.id} order by created_at, dedupe_key`
}

/**
 * The kinds of the household's alerts.
 * @param h - The household.
 * @returns The kinds, oldest first.
 */
async function kindsOf(h: Home): Promise<string[]> {
  const alerts = await alertsOf(h)
  return alerts.map((alert) => alert.kind)
}

/**
 * The household's alerts of one kind.
 * @param h - The household.
 * @param kind - The kind.
 * @returns The rows.
 */
async function alertsOfKind(h: Home, kind: string) {
  const alerts = await alertsOf(h)
  return alerts.filter((alert) => alert.kind === kind)
}

/**
 * The household's queued notification jobs of one type.
 * @param h - The household.
 * @param type - The notification type.
 * @returns The jobs' data.
 */
async function noticesOfType(h: Home, type: string): Promise<NotificationJobData[]> {
  const notices = await noticesOf(h)
  return notices.filter((data) => data.type === type)
}

/**
 * The household's queued notification jobs.
 * @param h - The household.
 * @returns The jobs' data.
 */
async function noticesOf(h: Home): Promise<NotificationJobData[]> {
  const userIds = new Set([h.owner.id, h.partner.id])
  const jobs = await queuedJobs<NotificationJobData>(getNotificationQueue())
  return jobs.map((job) => job.data).filter((data) => userIds.has(data.userId))
}

/**
 * Order two strings.
 * @param left - One.
 * @param right - The other.
 * @returns Negative, zero or positive.
 */
function byText(left: string, right: string): number {
  return left.localeCompare(right)
}

/**
 * An instant from its Asia/Kolkata wall-clock reading.
 * @param local - For example `2026-12-05T08:00`.
 * @returns The instant.
 */
function ist(local: string): Date {
  return new Date(`${local}:00+05:30`)
}

/**
 * A household with the November bill (₹6,24,800 due 10 December unless
 * given) and the December statement that prints what was paid towards it.
 * @param totalDueMinor - The November bill.
 * @returns The household and both statement ids.
 */
async function billedWithCover(
  totalDueMinor = 62_480_000
): Promise<{ h: Home; novemberId: string; decemberId: string }> {
  const h = await home()
  const novemberId = await addCardStatement(h, {
    periodStart: '2026-10-21',
    periodEnd: '2026-11-20',
    totalDueMinor,
    dueDate: '2026-12-10',
  })
  const decemberId = await addCardStatement(h, {
    periodStart: '2026-11-21',
    periodEnd: '2026-12-20',
    totalDueMinor: 40_000_000,
    dueDate: '2027-01-09',
  })
  return { h, novemberId, decemberId }
}

/**
 * A household whose November bill of ₹68,940 is due on 10 December.
 * @param options - Whether the card names its paying account.
 * @param options.paysFrom - False for a card with no paying account.
 * @returns The household and the statement id.
 */
async function billedForBalance(options: { paysFrom?: boolean } = {}) {
  const h = await home(options)
  const statementId = await addCardStatement(h, {
    periodStart: '2026-10-21',
    periodEnd: '2026-11-20',
    totalDueMinor: 6_894_000,
    dueDate: '2026-12-10',
  })
  return { h, statementId }
}

/**
 * A household whose November bill of ₹72,650 is due on 10 December.
 * @returns The household and the statement id.
 */
async function billedForDue() {
  const h = await home()
  const statementId = await addCardStatement(h, {
    periodStart: '2026-10-21',
    periodEnd: '2026-11-20',
    totalDueMinor: 7_265_000,
    dueDate: '2026-12-10',
  })
  return { h, statementId }
}

describe('card_interest_charged', () => {
  it('interest alert once per statement', async () => {
    const h = await home()
    const statementId = await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-12-10',
      financeChargesMinor: 360_000,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-11-23T08:00'))
    await evaluateCardAlerts(h.tenant.id, ist('2026-11-24T08:00'))

    const alerts = await alertsOf(h)
    expect(alerts.filter((alert) => alert.kind === 'card_interest_charged')).toEqual([
      expect.objectContaining({ dedupeKey: `interest:${statementId}`, statementId }),
    ])
    const notices = await noticesOfType(h, 'finance_card_interest_charged')
    expect(notices).toHaveLength(2)
    expect(notices[0]?.body).toContain('₹3,600')
    expect(notices[0]?.body).toContain('Regalia ••2958')
  })

  it('fires with no due date, which the other alerts skip', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: null,
      financeChargesMinor: 1000,
    })
    await setSavingsBalance(h, '2026-11-21', 100)

    await evaluateCardAlerts(h.tenant.id, ist('2026-11-23T08:00'))

    const alerts = await alertsOf(h)
    expect(alerts.map((alert) => alert.kind)).toEqual(['card_interest_charged'])
    expect(alerts[0]?.isEmailed).toBe(true)
  })

  it('fires for a statement that prints no total due', async () => {
    const h = await home()
    await addStatement(h, h.cardId, '2026-10-21', '2026-11-20', {
      finance_charges_minor: 360_000,
      due_date: '2026-12-10',
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-11-23T08:00'))

    expect(await kindsOf(h)).toEqual(['card_interest_charged'])
    const notices = await noticesOfType(h, 'finance_card_interest_charged')
    expect(notices[0]?.body).toContain('Pay the full amount due by 10 December 2026')
  })

  it('stays quiet for a statement with no finance charges', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 0,
      dueDate: '2026-12-10',
      financeChargesMinor: 0,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-11-23T08:00'))

    expect(await alertsOf(h)).toEqual([])
  })
})

describe('card_partial_payment', () => {
  it('partial payment detected when ₹1,50,000 paid against ₹4,38,250 due', async () => {
    const { h, novemberId, decemberId } = await billedWithCover(43_825_000)
    await payCard(h, decemberId, '2026-12-05', 15_000_000)
    // Neither counts: a refund is no payment, and the 12 December one came after the due date.
    await addLine(h, {
      accountId: h.cardId,
      statementId: decemberId,
      postedOn: '2026-12-06',
      amountMinor: 1_000_000,
      direction: 'credit',
      flags: ['refund'],
    })
    await payCard(h, decemberId, '2026-12-12', 28_825_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-22T08:00'))

    const partial = await alertsOfKind(h, 'card_partial_payment')
    expect(partial).toEqual([
      expect.objectContaining({
        dedupeKey: `partial:${novemberId}`,
        statementId: novemberId,
        isEmailed: false,
      }),
    ])
    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices).toHaveLength(2)
    expect(notices[0]?.body).toContain('₹1,50,000')
    expect(notices[0]?.body).toContain('₹4,38,250')
    expect(notices[0]?.body).toContain('₹2,88,250')
    expect(notices[0]?.body).toContain('10 December 2026')
    // 10 December is more than a day before 22 December, so the alert is in-app only.
    expect(notices[0]?.email).toBeUndefined()
  })

  it('no partial alert when paid in full', async () => {
    const { h, decemberId } = await billedWithCover()
    await payCard(h, decemberId, '2026-11-25', 20_000_000)
    await payCard(h, decemberId, '2026-12-10', 42_480_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-22T08:00'))

    expect(await kindsOf(h)).not.toContain('card_partial_payment')
  })

  it('partial alert fires from savings-side data before the next card statement', async () => {
    const h = await home()
    const novemberId = await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(h, savingsStatementId, '2026-12-05', 20_000_000)
    // On the statement date itself: before the window, so it pays the bill before this one.
    await payFromSavings(h, savingsStatementId, '2026-11-20', 9_900_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    expect(await alertsOfKind(h, 'card_partial_payment')).toEqual([
      expect.objectContaining({ statementId: novemberId, isEmailed: true }),
    ])
    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices).toHaveLength(2)
    expect(notices[0]?.body).toContain('You paid ₹2,00,000 of the ₹6,24,800')
    expect(notices[0]?.body).toContain('₹4,24,800')
    expect(notices[0]?.email).toBeDefined()
  })

  it('counts a payment once when its savings debit and card credit are paired', async () => {
    const { h, decemberId } = await billedWithCover()
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    const groupId = randomUUID()
    await payFromSavings(h, savingsStatementId, '2026-12-05', 20_000_000, groupId)
    await addLine(h, {
      accountId: h.cardId,
      statementId: decemberId,
      postedOn: '2026-12-05',
      amountMinor: 20_000_000,
      direction: 'credit',
      flags: ['transfer'],
      description: 'CREDIT CARD PAYMENT NETBANKING',
      groupId,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices).toHaveLength(2)
    expect(notices[0]?.body).toContain('You paid ₹2,00,000 of the ₹6,24,800')
  })

  it('adds an unpaired savings payment to an unpaired card credit, so a bill paid in two parts is paid', async () => {
    const { h, decemberId } = await billedWithCover()
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(h, savingsStatementId, '2026-12-01', 42_480_000)
    await payCard(h, decemberId, '2026-12-05', 20_000_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    expect(await kindsOf(h)).not.toContain('card_partial_payment')
  })

  it.each([
    ['2026-12-20T08:00', true],
    ['2026-12-21T08:00', false],
  ] as const)(
    'emails a part payment found up to 10 days after the due date (%s: %s)',
    async (at, isEmailed) => {
      const h = await home()
      await addCardStatement(h, {
        periodStart: '2026-10-21',
        periodEnd: '2026-11-20',
        totalDueMinor: 62_480_000,
        dueDate: '2026-12-10',
      })
      const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
      await payFromSavings(h, savingsStatementId, '2026-12-05', 20_000_000)

      await evaluateCardAlerts(h.tenant.id, ist(at))

      expect(await alertsOfKind(h, 'card_partial_payment')).toEqual([
        expect.objectContaining({ isEmailed }),
      ])
      const notices = await noticesOfType(h, 'finance_card_partial_payment')
      expect(notices.map((data) => data.email === undefined)).toEqual([!isEmailed, !isEmailed])
    }
  )

  it("counts an unpaired bill payment naming one card's number only for that card", async () => {
    const h = await home()
    const regaliaId = await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    await addSecondCard(h, 20_000_000)
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(
      h,
      savingsStatementId,
      '2026-12-05',
      20_000_000,
      null,
      'BILLPAY DR-HDFCXXXXXXXXXXXX8406'
    )

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    const partial = await alertsOfKind(h, 'card_partial_payment')
    expect(partial.map((alert) => alert.statementId)).toEqual([regaliaId])
    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices[0]?.body).toContain('You paid ₹0 of the ₹6,24,800')
  })

  it('reads a card number only as four digits standing alone, not inside a longer reference', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    // Card B is gone, so Regalia is the only card the account pays, and it names no card at all.
    const otherCardId = await addSecondCard(h, 100)
    await sql`update finance_accounts set deleted_at = now() where id = ${otherCardId}`
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(
      h,
      savingsStatementId,
      '2026-12-05',
      62_480_000,
      null,
      'IBBILLPAYDR-HDFCVI REF 0184061234'
    )

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    expect(await kindsOf(h)).not.toContain('card_partial_payment')
  })

  it("does not credit the live card with a payment naming a removed card's number", async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    const otherCardId = await addSecondCard(h, 100)
    await sql`update finance_accounts set deleted_at = now() where id = ${otherCardId}`
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(
      h,
      savingsStatementId,
      '2026-12-05',
      62_480_000,
      null,
      'BILLPAY DR-HDFCXXXXXXXXXXXX8406'
    )

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices[0]?.body).toContain('You paid ₹0 of the ₹6,24,800')
  })

  it('matches a masked card number such as XXXXXX2958', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    await addSecondCard(h, 62_480_000)
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(
      h,
      savingsStatementId,
      '2026-12-05',
      62_480_000,
      null,
      'BILLPAY DR-HDFCXXXXXX2958 REF 0184061234'
    )

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    // Paid towards Regalia only; Millennia ••8406 has no payment, and its digits inside the reference do not count.
    const partial = await alertsOfKind(h, 'card_partial_payment')
    expect(partial).toHaveLength(1)
    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices[0]?.body).toContain('Millennia ••8406')
  })

  it('counts an unpaired payment naming no card only when the account pays one card', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    await addSecondCard(h, 100)
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(h, savingsStatementId, '2026-12-05', 62_480_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    // Two cards draw on the account, so the payment is neither card's until a statement pairs it.
    const partial = await alertsOfKind(h, 'card_partial_payment')
    expect(partial).toHaveLength(2)
  })

  it.each([
    ['an ICICI card payment', 'NEFT DR-ICICIBANKCREDITCA-XYZ'],
    ['a CRED payment', 'UPI-CRED CLUB-CREDCCBP-PAYMENT ON CRED'],
    ['a Google Pay card payment', 'UPI-GOOGLE PAY-CREDITCARD BILL'],
    ['an HDFC BillPay naming no card code', 'BILLPAY DR HDFC CARD'],
  ])('does not count %s naming no card number towards the HDFC card', async (_label, text) => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(h, savingsStatementId, '2026-12-05', 62_480_000, null, text)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices[0]?.body).toContain('You paid ₹0 of the ₹6,24,800')
  })

  it("counts an HDFC BillPay card payment naming no card number towards the account's one HDFC card", async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(
      h,
      savingsStatementId,
      '2026-12-05',
      62_480_000,
      null,
      'IBBILLPAYDR-HDFCVI-400000XXXXXX0000'
    )

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    expect(await kindsOf(h)).not.toContain('card_partial_payment')
  })

  it('counts an issuer-marked payment only towards the card of that issuer', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    const [icici] = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask, pays_from_account_id)
      values (${h.tenant.id}, 'icici', 'credit_card', 'Amazon Pay', '7788', ${h.savingsId})
      returning id`
    const iciciStatementId = await addStatement(h, icici?.id ?? '', '2026-10-21', '2026-11-20', {
      finance_charges_minor: 0,
      total_due_minor: 4_500_000,
      due_date: '2026-12-10',
    })
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    await payFromSavings(
      h,
      savingsStatementId,
      '2026-12-05',
      4_500_000,
      null,
      'NEFT DR-ICICIBANKCREDITCA-XYZ'
    )

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    const partial = await alertsOfKind(h, 'card_partial_payment')
    expect(partial.map((alert) => alert.statementId)).not.toContain(iciciStatementId)
    expect(partial).toHaveLength(1)
    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices[0]?.body).toContain('You paid ₹0 of the ₹6,24,800')
  })

  it('counts a paid-on-the-due-date debit whose card credit posts the next day', async () => {
    const { h, decemberId } = await billedWithCover()
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    const groupId = randomUUID()
    await payFromSavings(h, savingsStatementId, '2026-12-10', 62_480_000, groupId)
    await addLine(h, {
      accountId: h.cardId,
      statementId: decemberId,
      postedOn: '2026-12-11',
      amountMinor: 62_480_000,
      direction: 'credit',
      flags: ['transfer'],
      description: 'CREDIT CARD PAYMENT NETBANKING',
      groupId,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    expect(await kindsOf(h)).not.toContain('card_partial_payment')
  })

  it("does not count a debit paired with another card's credit", async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    const otherCardId = await addSecondCard(h, 62_480_000)
    const [otherStatement] = await sql<{ id: string }[]>`
      select id from finance_statements where account_id = ${otherCardId}`
    const savingsStatementId = await addSavingsStatement(h, '2026-12-15')
    const groupId = randomUUID()
    await payFromSavings(h, savingsStatementId, '2026-12-05', 62_480_000, groupId)
    await addLine(h, {
      accountId: otherCardId,
      statementId: otherStatement?.id ?? '',
      postedOn: '2026-12-05',
      amountMinor: 62_480_000,
      direction: 'credit',
      flags: ['transfer'],
      description: 'CREDIT CARD PAYMENT NETBANKING',
      groupId,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-16T08:00'))

    const partial = await alertsOfKind(h, 'card_partial_payment')
    expect(partial).toHaveLength(1)
    const notices = await noticesOfType(h, 'finance_card_partial_payment')
    expect(notices[0]?.body).toContain('Regalia ••2958')
  })

  it('waits until a later statement covers the due date', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-11T08:00'))

    expect(await kindsOf(h)).not.toContain('card_partial_payment')
  })

  it('emails when a statement ending on the due date is read the next day', async () => {
    const h = await home()
    const novemberId = await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 62_480_000,
      dueDate: '2026-12-10',
    })
    const coverId = await addCardStatement(h, {
      periodStart: '2026-11-21',
      periodEnd: '2026-12-10',
      totalDueMinor: 0,
      dueDate: '2026-12-30',
    })
    await payCard(h, coverId, '2026-12-05', 20_000_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-11T08:00'))

    expect(await alertsOfKind(h, 'card_partial_payment')).toEqual([
      expect.objectContaining({ statementId: novemberId, isEmailed: true }),
    ])
  })
})

describe('card_bill_exceeds_balance', () => {
  it('shortfall alert when paying account balance ₹41,000 < ₹68,940 due', async () => {
    const { h, statementId } = await billedForBalance()
    await setSavingsBalance(h, '2026-12-03', 4_100_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    const shortfall = await alertsOfKind(h, 'card_bill_exceeds_balance')
    expect(shortfall).toEqual([
      expect.objectContaining({ dedupeKey: `shortfall:${statementId}`, isEmailed: true }),
    ])
    const notices = await noticesOfType(h, 'finance_card_bill_exceeds_balance')
    expect(notices).toHaveLength(2)
    const body = notices[0]?.body ?? ''
    expect(body).toContain('₹68,940')
    expect(body).toContain('₹41,000')
    expect(body).toContain('Joint Savings ••1234')
    expect(body).toContain('10 December 2026')
    expect(body).not.toContain('SECRETSHOP')
  })

  it('subtracts what was already paid before comparing', async () => {
    const { h, statementId } = await billedForBalance()
    await setSavingsBalance(h, '2026-12-03', 4_100_000)
    const decemberId = await addCardStatement(h, {
      periodStart: '2026-11-21',
      periodEnd: '2026-12-20',
      totalDueMinor: 0,
      dueDate: '2027-01-09',
    })
    await payCard(h, decemberId, '2026-12-01', 5_000_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    const alerts = await alertsOf(h)
    const kinds = alerts
      .filter((alert) => alert.statementId === statementId)
      .map((alert) => alert.kind)
    expect(kinds).not.toContain('card_bill_exceeds_balance')
    expect(kinds).toContain('card_bill_due')
  })

  it('reads a newer savings statement closing balance over an older line', async () => {
    const { h } = await billedForBalance()
    await setSavingsBalance(h, '2026-11-25', 100)
    await addStatement(h, h.savingsId, '2026-11-26', '2026-12-04', {
      opening_minor: 100,
      closing_minor: 9_000_000,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    expect(await kindsOf(h)).not.toContain('card_bill_exceeds_balance')
  })

  it('no alert without paysFromAccountId', async () => {
    const { h } = await billedForBalance({ paysFrom: false })
    await setSavingsBalance(h, '2026-12-03', 4_100_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    expect(await kindsOf(h)).toEqual(['card_bill_due'])
  })

  it('treats a soft-deleted paying account as unset', async () => {
    const { h } = await billedForBalance()
    await setSavingsBalance(h, '2026-12-03', 4_100_000)
    await sql`update finance_accounts set deleted_at = now() where id = ${h.savingsId}`

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    expect(await kindsOf(h)).toEqual(['card_bill_due'])
  })

  it('skips when no balance of the paying account is known', async () => {
    const { h } = await billedForBalance()

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    expect(await kindsOf(h)).toEqual(['card_bill_due'])
  })
})

describe('card_bill_due', () => {
  it('due reminder 5 days ahead', async () => {
    const { h, statementId } = await billedForDue()

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-04T08:00'))
    expect(await alertsOf(h)).toEqual([])

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))
    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    expect(await alertsOf(h)).toEqual([
      expect.objectContaining({
        kind: 'card_bill_due',
        dedupeKey: `due:${statementId}`,
        isEmailed: true,
      }),
    ])
    const notices = await noticesOf(h)
    expect(notices.map((data) => data.type)).toEqual([
      'finance_card_bill_due',
      'finance_card_bill_due',
    ])
    expect(notices[0]?.body).toContain('₹72,650')
    expect(notices[0]?.body).toContain('10 December 2026')
  })

  it('counts days in Asia/Kolkata, not UTC', async () => {
    const { h } = await billedForDue()

    // 00:30 on 5 December in Kolkata is still 4 December in UTC.
    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T00:30'))

    expect(await kindsOf(h)).toEqual(['card_bill_due'])
  })

  it('stays quiet once the bill is paid in full', async () => {
    const { h } = await billedForDue()
    const decemberId = await addCardStatement(h, {
      periodStart: '2026-11-21',
      periodEnd: '2026-12-20',
      totalDueMinor: 0,
      dueDate: '2027-01-09',
    })
    await payCard(h, decemberId, '2026-11-28', 7_265_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))

    expect(await alertsOf(h)).toEqual([])
  })

  it('counts a bank-side payment towards the bill, but not one on the statement date', async () => {
    const { h } = await billedForDue()
    const savingsStatementId = await addSavingsStatement(h, '2026-12-03')
    await payFromSavings(h, savingsStatementId, '2026-11-20', 7_265_000)

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))
    expect(await kindsOf(h)).toEqual(['card_bill_due'])

    const other = await billedForDue()
    const otherStatementId = await addSavingsStatement(other.h, '2026-12-03')
    await payFromSavings(other.h, otherStatementId, '2026-12-01', 7_265_000)

    await evaluateCardAlerts(other.h.tenant.id, ist('2026-12-05T08:00'))
    expect(await alertsOf(other.h)).toEqual([])
  })

  it('skips a statement with no due date', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: null,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))

    expect(await alertsOf(h)).toEqual([])
  })

  it("skips a soft-deleted card's statements and a statement still being read", async () => {
    const { h } = await billedForDue()
    const other = await addCardStatement(h, {
      periodStart: '2026-09-21',
      periodEnd: '2026-10-20',
      totalDueMinor: 100,
      dueDate: '2026-12-09',
      status: 'parsing',
    })
    expect(other).not.toBe('')
    await sql`update finance_accounts set deleted_at = now() where id = ${h.cardId}`

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))

    expect(await alertsOf(h)).toEqual([])
  })
})

describe('recipients and delivery', () => {
  it('alerts go to both members', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-12-10',
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))

    const notices = await noticesOf(h)
    expect(notices.map((data) => data.userId).toSorted(byText)).toEqual(
      [h.owner.id, h.partner.id].toSorted(byText)
    )
    for (const data of notices) {
      expect(data.email).toMatchObject({ templateKey: 'finance_card_alert' })
      expect(data.dedupeKey).not.toContain(':')
    }
    const owners = notices.find((data) => data.userId === h.owner.id)
    expect(owners?.email?.to).toBe(h.owner.email.toLowerCase())
  })

  it('skips a deactivated member', async () => {
    const h = await home()
    await sql`update users set active = false where id = ${h.partner.id}`
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-12-10',
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))

    const notices = await noticesOf(h)
    expect(notices.map((data) => data.userId)).toEqual([h.owner.id])
  })

  it('historical statement alert is in-app only (no email job)', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-04-21',
      periodEnd: '2026-05-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-06-10',
      financeChargesMinor: 740_000,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-11-28T08:00'))

    expect(await alertsOf(h)).toEqual([
      expect.objectContaining({ kind: 'card_interest_charged', isEmailed: false }),
    ])
    const notices = await noticesOf(h)
    expect(notices).toHaveLength(2)
    for (const data of notices) expect(data.email).toBeUndefined()
  })

  it('a due date one day back still emails; two days back does not', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 100,
      dueDate: '2026-12-10',
      financeChargesMinor: 100,
    })
    await addCardStatement(h, {
      periodStart: '2026-10-20',
      periodEnd: '2026-11-19',
      totalDueMinor: 100,
      dueDate: '2026-12-09',
      financeChargesMinor: 100,
    })

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-11T08:00'))

    const interest = await alertsOfKind(h, 'card_interest_charged')
    expect(interest.map((alert) => alert.isEmailed)).toEqual(expect.arrayContaining([false, true]))
    expect(interest).toHaveLength(2)
  })

  it('keeps an alert whose notices could not be queued pending, and the next run sends it once', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-12-10',
    })
    const add = vi
      .spyOn(notificationJob, 'addNotificationJob')
      .mockRejectedValueOnce(new Error('Redis is away'))

    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))
    const pending = await alertsOf(h)
    expect(pending).toEqual([expect.objectContaining({ kind: 'card_bill_due', notifiedAt: null })])

    // A day on, the bill is no longer five days out, but the recorded alert still goes out.
    await evaluateCardAlerts(h.tenant.id, ist('2026-12-06T08:00'))

    const sent = await alertsOf(h)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.notifiedAt).not.toBeNull()
    expect(add).toHaveBeenCalled()
    const notices = await noticesOf(h)
    expect(notices.map((data) => data.userId).toSorted(byText)).toEqual(
      [h.owner.id, h.partner.id].toSorted(byText)
    )
  })
})

describe('delivery through the notification worker', () => {
  it('stores the in-app row and queues the card alert mail under its derived job id', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-12-10',
    })
    await evaluateCardAlerts(h.tenant.id, ist('2026-12-05T08:00'))
    const jobs = await queuedJobs<NotificationJobData>(getNotificationQueue())
    const job = jobs.find((each) => each.data.userId === h.owner.id)
    if (!job) throw new Error('expected the owner notice job')

    await processNotificationJob(job)

    const rows = await sql<{ type: string; body: string }[]>`
      select type, body from notifications where user_id = ${h.owner.id}`
    expect(rows).toEqual([
      { type: 'finance_card_bill_due', body: expect.stringContaining('₹72,650') as unknown },
    ])
    const mails = await queuedJobs<{ templateKey: string }>(getEmailQueue())
    const mail = mails.find((each) => each.id === `notification-email-${job.data.dedupeKey ?? ''}`)
    expect(mail?.id?.length).toBeGreaterThan(100)
    expect(mail?.data).toMatchObject({ templateKey: 'finance_card_alert' })
  })
})

describe('runCardAlerts', () => {
  it('skips a soft-deleted household', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-12-10',
    })
    await sql`update tenants set deleted_at = now() where id = ${h.tenant.id}`

    await runCardAlerts(ist('2026-12-05T08:00'))

    expect(await alertsOf(h)).toEqual([])
  })

  it('throws a count-only error while an alert stays unsent, so the job retries', async () => {
    const h = await home()
    await addCardStatement(h, {
      periodStart: '2026-10-21',
      periodEnd: '2026-11-20',
      totalDueMinor: 7_265_000,
      dueDate: '2026-12-10',
    })
    vi.spyOn(notificationJob, 'addNotificationJob').mockRejectedValue(new Error('Redis is away'))

    await expect(runCardAlerts(ist('2026-12-05T08:00'))).rejects.toThrow(
      /^Card alerts did not finish for \d+ households\.$/
    )
    expect(await alertsOf(h)).toEqual([expect.objectContaining({ notifiedAt: null })])
  })

  it('evaluates every household with a card, each on its own rows', async () => {
    const first = await home()
    const second = await home()
    for (const h of [first, second]) {
      await addCardStatement(h, {
        periodStart: '2026-10-21',
        periodEnd: '2026-11-20',
        totalDueMinor: 7_265_000,
        dueDate: '2026-12-10',
      })
    }

    await runCardAlerts(ist('2026-12-05T08:00'))

    for (const h of [first, second]) {
      expect(await kindsOf(h)).toEqual(['card_bill_due'])
      expect(await noticesOf(h)).toHaveLength(2)
    }
  })
})
