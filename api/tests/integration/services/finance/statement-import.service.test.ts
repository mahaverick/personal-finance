/**
 * @file The statement import against the real database, storage and queues,
 * with the parser stubbed by synthetic `ParseResult` JSON (fake names and
 * amounts, never a real statement): lines are stored once per account,
 * identical lines in one statement both import, the parser's answers set the
 * status, a mask mismatch stores nothing, failing checks name themselves in
 * rupees, neighbouring statements chain both ways whatever the upload order,
 * cardholders map to people, card lines are flagged, the uploader hears once,
 * and deleting a statement deletes its lines.
 */
import { randomUUID } from 'node:crypto'
import { UnrecoverableError } from 'bullmq'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  STATEMENT_ACCOUNT_MISMATCH_MESSAGE,
  STATEMENT_ACCOUNT_REMOVED_MESSAGE,
  STATEMENT_FAILED_MESSAGES,
  STATEMENT_PASSWORD_NEEDED_MESSAGE,
  STATEMENT_UNSUPPORTED_MESSAGE,
  type FinanceStatementFormat,
} from '@/constants/finance.constants'
import type { FinanceStatement } from '@/database/models/finance-statement.model'
import type { FinanceTransaction } from '@/database/models/finance-transaction.model'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import type { NotificationJobData } from '@/jobs/notification.job'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import { FinanceStatementRepository } from '@/repositories/finance-statement.repository'
import { FinanceTransactionRepository } from '@/repositories/finance-transaction.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { deleteAccount, listMembers, setAccountPassword } from '@/services/finance/account.service'
import * as parserClient from '@/services/finance/parser-client.service'
import type { ParseOutcome, ParseResult } from '@/services/finance/parser-client.service'
import {
  importStatement,
  markImportFailed,
  StatementImportRetryableError,
} from '@/services/finance/statement-import.service'
import { deleteStatement, retryStatement } from '@/services/finance/statement.service'
import { renderForMessage } from '@/services/mailer.service'
import { deleteObject, putObject } from '@/services/object-storage.service'
import { closeQueue, getNotificationQueue, getStatementImportQueue } from '@/services/queue.service'
import { truncateAuditLogs } from '../../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'
import { queuedJobs } from '../../../helpers/queue-jobs'

const tenantRepository = new TenantRepository()
const membershipRepository = new UserMembershipRepository()
const statementRepository = new FinanceStatementRepository()
const transactionRepository = new FinanceTransactionRepository()
const tenantIds: string[] = []
const storedKeys: string[] = []

beforeEach(async () => {
  await getNotificationQueue().obliterate({ force: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(storedKeys.splice(0).map((key) => deleteObject(key)))
  await truncateAuditLogs()
  await getNotificationQueue().obliterate({ force: true })
  await getStatementImportQueue().obliterate({ force: true })
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

afterAll(async () => {
  await closeQueue()
})

/**
 * A household: its owner, a second person, and their finance member ids.
 */
interface Household {
  owner: User
  partner: User
  tenant: Tenant
  ownerMemberId: string
  partnerMemberId: string
}

/**
 * A household of two people, Asha Rao (owner) and Ravi Rao (editor).
 * @returns The household.
 */
async function household(): Promise<Household> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const partner = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Import Home',
    slug: `import-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  await membershipRepository.create({ userId: partner.id, tenantId: tenant.id, role: 'editor' })
  const members = await listMembers(tenant.id)
  /**
   * The finance member made for a user's membership.
   * @param user - The user.
   * @returns The member id.
   */
  const memberOf = (user: User): string => {
    const member = members.find((each) => each.userId === user.id)
    if (!member) throw new Error('expected a finance member per membership')
    return member.id
  }
  return {
    owner,
    partner,
    tenant,
    ownerMemberId: memberOf(owner),
    partnerMemberId: memberOf(partner),
  }
}

/**
 * Add an account to the household, owned by the owner.
 * @param home - The household.
 * @param kind - Savings or credit card.
 * @param institution - HDFC (the default) or ICICI, which only has a card layout.
 * @returns The account id.
 */
async function addAccount(
  home: Household,
  kind: 'savings' | 'credit_card',
  institution: 'hdfc' | 'icici' = 'hdfc'
): Promise<string> {
  let format: FinanceStatementFormat = kind === 'savings' ? 'hdfc_savings' : 'hdfc_credit_card'
  if (institution === 'icici') format = 'icici_credit_card'
  const [row] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, statement_format, name, number_mask, owner_member_id)
    values (${home.tenant.id}, ${institution}, ${kind}, ${format}, ${kind === 'savings' ? 'Joint Savings' : 'Rewards Card'},
            ${kind === 'savings' ? '1234' : '8406'}, ${home.ownerMemberId})
    returning id`
  if (!row) throw new Error('expected an account row')
  return row.id
}

/**
 * Upload a synthetic PDF for an account, as the owner, straight to storage and the table.
 * @param home - The household.
 * @param accountId - The account.
 * @returns The queued statement.
 */
async function addStatement(home: Household, accountId: string): Promise<FinanceStatement> {
  const id = randomUUID()
  const fileKey = `tenants/${home.tenant.id}/statements/${id}.pdf`
  await putObject(fileKey, Buffer.from(`%PDF-1.7\n% synthetic ${id}\n%%EOF\n`))
  storedKeys.push(fileKey)
  return statementRepository.insert({
    id,
    tenantId: home.tenant.id,
    accountId,
    uploadedByUserId: home.owner.id,
    fileKey,
    fileSha256: 'ab'.repeat(32).slice(0, 56) + id.replaceAll('-', '').slice(0, 8),
    byteSize: 64,
    status: 'queued',
  })
}

/**
 * One synthetic savings line: date, narration, paise, direction.
 */
type SavingsLine = [
  date: string,
  description: string,
  amountMinor: number,
  direction: 'debit' | 'credit',
]

/**
 * A savings `ParseResult` whose running balances, totals and counts agree.
 * @param period - The statement period.
 * @param period.start - The first day.
 * @param period.end - The last day.
 * @param openingMinor - The opening balance.
 * @param lines - The lines in order.
 * @param overrides - Fields to replace on the result.
 * @returns The result.
 */
function savingsResult(
  period: { start: string; end: string },
  openingMinor: number,
  lines: SavingsLine[],
  overrides: Partial<ParseResult> = {}
): ParseResult {
  let balance = openingMinor
  let debitTotal = 0
  let creditTotal = 0
  const transactions = lines.map(([date, description, amount, direction], index) => {
    balance += direction === 'credit' ? amount : -amount
    if (direction === 'credit') creditTotal += amount
    else debitTotal += amount
    return {
      date,
      time: null,
      description,
      amount_minor: amount,
      direction,
      reference: `REF${date.replaceAll('-', '')}${direction === 'credit' ? 'C' : 'D'}`,
      balance_minor: balance,
      cardholder: null,
      is_international: false,
      line_no: index + 1,
    }
  })
  const debitCount = lines.filter((line) => line[3] === 'debit').length
  return {
    kind: 'statement',
    format: 'hdfc_savings',
    account_mask: '1234',
    period,
    summary: {
      opening_minor: openingMinor,
      closing_minor: balance,
      debit_total_minor: debitTotal,
      credit_total_minor: creditTotal,
      debit_count: debitCount,
      credit_count: lines.length - debitCount,
    },
    transactions,
    reconciliation: {
      ok: true,
      checks: [
        {
          name: 'balance_equation',
          expected_minor: balance,
          actual_minor: balance,
          difference_minor: 0,
        },
      ],
    },
    ...overrides,
  }
}

/**
 * One synthetic card line.
 */
interface CardLine {
  date: string
  description: string
  amountMinor: number
  direction?: 'debit' | 'credit'
  cardholder?: string | null
  time?: string | null
}

/**
 * A card `ParseResult` whose net check passes.
 * @param period - The billing period.
 * @param period.start - The first day.
 * @param period.end - The last day.
 * @param previousDuesMinor - The previous statement's total due as this one prints it.
 * @param lines - The lines in order.
 * @returns The result.
 */
function cardResult(
  period: { start: string; end: string },
  previousDuesMinor: number,
  lines: CardLine[]
): ParseResult {
  let debits = 0
  let credits = 0
  const transactions = lines.map((line, index) => {
    const direction = line.direction ?? 'debit'
    if (direction === 'credit') credits += line.amountMinor
    else debits += line.amountMinor
    return {
      date: line.date,
      time: line.time ?? '10:15',
      description: line.description,
      amount_minor: line.amountMinor,
      direction,
      reference: null,
      balance_minor: null,
      cardholder: line.cardholder ?? null,
      is_international: false,
      line_no: index + 1,
    }
  })
  const totalDue = previousDuesMinor - credits + debits
  return {
    kind: 'statement',
    format: 'hdfc_credit_card',
    account_mask: '8406',
    period,
    summary: {
      previous_dues_minor: previousDuesMinor,
      payments_minor: credits,
      purchases_minor: debits,
      finance_charges_minor: 0,
      total_due_minor: totalDue,
      minimum_due_minor: Math.round(totalDue / 20),
      due_date: period.end,
    },
    transactions,
    reconciliation: {
      ok: true,
      checks: [
        { name: 'net', expected_minor: totalDue, actual_minor: totalDue, difference_minor: 0 },
      ],
    },
  }
}

/**
 * A parser check off by a difference.
 * @param name - The check.
 * @param difference - The difference, in paise or lines.
 * @returns The check.
 */
function check(name: string, difference: number) {
  return { name, expected_minor: 0, actual_minor: difference, difference_minor: difference }
}

/**
 * Stub the parser with one answer for every call.
 * @param outcome - The answer.
 * @returns The spy.
 */
function stubParser(outcome: ParseOutcome) {
  return vi.spyOn(parserClient, 'parseStatement').mockResolvedValue(outcome)
}

/**
 * A statement's row as it is now.
 * @param home - The household.
 * @param statementId - The statement.
 * @returns The row.
 */
async function reload(home: Household, statementId: string): Promise<FinanceStatement> {
  const row = await statementRepository.findById(home.tenant.id, statementId)
  if (!row) throw new Error('expected the statement row')
  return row
}

/**
 * A statement's status as it is now.
 * @param home - The household.
 * @param statementId - The statement.
 * @returns The status.
 */
async function statusOf(home: Household, statementId: string): Promise<string> {
  const row = await reload(home, statementId)
  return row.status
}

/**
 * How many new lines a statement's import stored.
 * @param home - The household.
 * @param statementId - The statement.
 * @returns The count, or null before an import.
 */
async function importedCountOf(home: Household, statementId: string): Promise<number | null> {
  const row = await reload(home, statementId)
  return row.importedCount
}

/**
 * A statement's stored lines.
 * @param home - The household.
 * @param statementId - The statement.
 * @returns The rows.
 */
async function linesOf(home: Household, statementId: string): Promise<FinanceTransaction[]> {
  return transactionRepository.listByStatement(home.tenant.id, statementId)
}

/**
 * An account's stored lines as `[postedOn, statementId]`, in date order.
 * @param accountId - The account.
 * @returns The pairs.
 */
async function accountLines(accountId: string): Promise<[string, string][]> {
  const rows = await sql<{ posted_on: string; statement_id: string }[]>`
    select to_char(posted_on, 'YYYY-MM-DD') as posted_on, statement_id
    from finance_transactions where account_id = ${accountId} order by posted_on, id`
  return rows.map((row) => [row.posted_on, row.statement_id])
}

/**
 * A stored check by name.
 * @param statement - The statement.
 * @param name - The check's name.
 * @returns The check, or undefined.
 */
function checkNamed(
  statement: FinanceStatement,
  name: string
): { ok?: boolean; difference_minor: number } | undefined {
  const reconciliation = statement.reconciliation as {
    checks: { name: string; ok?: boolean; difference_minor: number }[]
  } | null
  return reconciliation?.checks.find((check) => check.name === name)
}

/**
 * The notification jobs queued for a user.
 * @param userId - The user.
 * @returns The jobs' data.
 */
async function noticesFor(userId: string): Promise<NotificationJobData[]> {
  const jobs = await queuedJobs<NotificationJobData>(getNotificationQueue())
  return jobs.map((job) => job.data).filter((data) => data.userId === userId)
}

/**
 * Twelve months of synthetic savings activity, 2026, one salary and one rent line a month.
 */
const YEAR_LINES: SavingsLine[] = Array.from({ length: 11 }, (_unused, month): SavingsLine[] => {
  const mm = String(month + 1).padStart(2, '0')
  return [
    [`2026-${mm}-01`, 'NEFT CR-ACME0001234-ACME PAYROLL-SALARY', 10_000_000, 'credit'],
    [
      `2026-${mm}-05`,
      'UPI-GREEN GROCER-grocer@okbank-HDFC0001234-512345678901-PAY',
      234_050,
      'debit',
    ],
  ]
}).flat()

describe('importStatement', () => {
  it('imports transactions and marks imported', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    const result = savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 500_000, [
      ['2026-01-02', 'UPI-CORNER TEA-tea@okbank-HDFC0001234-512345678901-PAY', 2000, 'debit'],
      ['2026-01-10', 'NEFT CR-ACME0001234-ACME PAYROLL-SALARY', 10_000_000, 'credit'],
      ['2026-01-15', 'ATM WDL 000123 MAIN ST', 500_000, 'debit'],
    ])
    const parse = stubParser({ kind: 'parsed', result })

    await importStatement(home.tenant.id, statement.id)

    expect(parse).toHaveBeenCalledWith(
      expect.objectContaining({ password: null, expectedFormat: 'hdfc_savings' })
    )
    const after = await reload(home, statement.id)
    expect(after).toMatchObject({
      status: 'imported',
      statusDetail: null,
      importedCount: 3,
      periodStart: '2026-01-01',
      periodEnd: '2026-01-31',
      parserFormat: 'hdfc_savings',
    })
    expect(after.summary).toMatchObject({ opening_minor: 500_000 })
    expect(after.reconciliation).toMatchObject({ ok: true, parser_ok: true })
    const lines = await linesOf(home, statement.id)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toMatchObject({
      accountId,
      memberId: home.ownerMemberId,
      postedOn: '2026-01-02',
      postedAt: null,
      merchant: 'CORNER TEA PAY',
      amountMinor: 2000,
      direction: 'debit',
      balanceMinor: 498_000,
      flags: [],
    })
    for (const line of lines) expect(line.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('overlapping export imports only new rows', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const opening = 1_000_000
    const full = savingsResult({ start: '2026-01-01', end: '2026-11-30' }, opening, YEAR_LINES)
    const first = await addStatement(home, accountId)
    stubParser({ kind: 'parsed', result: full })
    await importStatement(home.tenant.id, first.id)
    expect(await importedCountOf(home, first.id)).toBe(YEAR_LINES.length)

    // April to November of the same ledger: its opening is the balance at the end of March.
    const fromApril = YEAR_LINES.slice(6)
    const marchClose = full.transactions[5]?.balance_minor ?? 0
    const partial = savingsResult({ start: '2026-04-01', end: '2026-11-30' }, marchClose, fromApril)
    const second = await addStatement(home, accountId)
    stubParser({ kind: 'parsed', result: partial })
    await importStatement(home.tenant.id, second.id)

    const after = await reload(home, second.id)
    expect(after.status).toBe('imported')
    expect(after.importedCount).toBe(0)
    expect(checkNamed(after, 'chain_previous')).toBeUndefined()
    const [counted] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_transactions where account_id = ${accountId}`
    expect(counted?.count).toBe(YEAR_LINES.length)
  })

  it('identical rows in one statement both import', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card')
    const tea: CardLine = {
      date: '2026-01-05',
      description: 'CORNER TEA STALL',
      amountMinor: 2000,
    }
    const first = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: cardResult({ start: '2025-12-21', end: '2026-01-20' }, 0, [tea, tea]),
    })
    await importStatement(home.tenant.id, first.id)
    const lines = await linesOf(home, first.id)
    expect(lines).toHaveLength(2)
    expect(lines[0]?.fingerprint).not.toBe(lines[1]?.fingerprint)

    // The same pair in an export of the same period is the same two lines.
    const again = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: cardResult({ start: '2025-12-21', end: '2026-01-20' }, 0, [tea, tea]),
    })
    await importStatement(home.tenant.id, again.id)
    expect(await importedCountOf(home, again.id)).toBe(0)
  })

  it('wrong password → password_needed, then retry after setPassword imports', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    await setAccountPassword({ userId: home.owner.id }, home.tenant.id, accountId, 'old-pass')
    const statement = await addStatement(home, accountId)
    const result = savingsResult({ start: '2026-02-01', end: '2026-02-28' }, 100_000, [
      ['2026-02-03', 'UPI-BOOK SHOP-books@okbank-PAY', 45_000, 'debit'],
    ])
    vi.spyOn(parserClient, 'parseStatement').mockImplementation((request) => {
      const outcome: ParseOutcome =
        request.password === 'new-pass'
          ? { kind: 'parsed', result }
          : { kind: 'rejected', code: 'password_incorrect', status: 422 }
      return Promise.resolve(outcome)
    })

    await importStatement(home.tenant.id, statement.id)
    const stopped = await reload(home, statement.id)
    expect(stopped).toMatchObject({
      status: 'password_needed',
      statusDetail: STATEMENT_PASSWORD_NEEDED_MESSAGE,
    })
    expect(await linesOf(home, statement.id)).toHaveLength(0)

    await setAccountPassword({ userId: home.owner.id }, home.tenant.id, accountId, 'new-pass')
    await retryStatement({ userId: home.owner.id }, home.tenant.id, statement.id)
    await importStatement(home.tenant.id, statement.id)

    expect(await reload(home, statement.id)).toMatchObject({
      status: 'imported',
      statusDetail: null,
      importedCount: 1,
    })
  })

  it('account mask mismatch → account_mismatch, zero rows', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: savingsResult(
        { start: '2026-01-01', end: '2026-01-31' },
        0,
        [['2026-01-02', 'SALARY', 1000, 'credit']],
        { account_mask: '9999' }
      ),
    })

    await importStatement(home.tenant.id, statement.id)

    expect(await reload(home, statement.id)).toMatchObject({
      status: 'account_mismatch',
      statusDetail: STATEMENT_ACCOUNT_MISMATCH_MESSAGE,
      importedCount: null,
    })
    expect(await linesOf(home, statement.id)).toHaveLength(0)
  })

  it('unsupported → unsupported', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({ kind: 'rejected', code: 'unsupported_format', status: 422 })

    await importStatement(home.tenant.id, statement.id)

    expect(await reload(home, statement.id)).toMatchObject({
      status: 'unsupported',
      statusDetail: STATEMENT_UNSUPPORTED_MESSAGE,
    })
  })

  it.each([
    ['unreadable_pdf', 422],
    ['too_many_pages', 422],
    ['parse_timeout', 422],
    ['file_too_large', 413],
  ] as const)('%s → failed with its own detail', async (code, status) => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({ kind: 'rejected', code, status })

    await importStatement(home.tenant.id, statement.id)

    expect(await reload(home, statement.id)).toMatchObject({
      status: 'failed',
      statusDetail: STATEMENT_FAILED_MESSAGES[code],
    })
  })

  it('a parser outage throws for a retry and leaves the statement parsing until the last attempt fails', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({ kind: 'unavailable', reason: 'status 500' })

    await expect(importStatement(home.tenant.id, statement.id)).rejects.toBeInstanceOf(
      StatementImportRetryableError
    )
    expect(await statusOf(home, statement.id)).toBe('parsing')
    expect(await noticesFor(home.owner.id)).toHaveLength(0)

    await markImportFailed(home.tenant.id, statement.id, 'exhausted', 'run-1')
    expect(await reload(home, statement.id)).toMatchObject({
      status: 'failed',
      statusDetail: STATEMENT_FAILED_MESSAGES.exhausted,
    })
    expect(await noticesFor(home.owner.id)).toHaveLength(1)
  })

  it('a late last-attempt failure never overwrites a finished import', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 0, [
        ['2026-01-02', 'SALARY', 1000, 'credit'],
      ]),
    })
    await importStatement(home.tenant.id, statement.id)

    await markImportFailed(home.tenant.id, statement.id, 'exhausted', 'run-2')

    expect(await statusOf(home, statement.id)).toBe('imported')
  })

  it('a refused request or an unreadable answer fails for good', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({ kind: 'rejected', code: 'invalid', status: 400 })

    await expect(importStatement(home.tenant.id, statement.id)).rejects.toBeInstanceOf(
      UnrecoverableError
    )
  })

  it('a deleted statement finishes quietly, without calling the parser', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    await statementRepository.delete(home.tenant.id, statement.id)
    const parse = stubParser({ kind: 'unavailable', reason: 'network' })

    await expect(importStatement(home.tenant.id, statement.id)).resolves.toBeUndefined()
    expect(parse).not.toHaveBeenCalled()
  })

  it('an account removed before or during the read fails the statement and stores nothing', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const before = await addStatement(home, accountId)
    const during = await addStatement(home, accountId)
    const result = savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 0, [
      ['2026-01-02', 'SALARY', 1000, 'credit'],
    ])
    vi.spyOn(parserClient, 'parseStatement').mockImplementation(async () => {
      await sql`update finance_accounts set deleted_at = now() where id = ${accountId}`
      const outcome: ParseOutcome = { kind: 'parsed', result }
      return outcome
    })

    await importStatement(home.tenant.id, during.id)
    await importStatement(home.tenant.id, before.id)

    for (const statement of [during, before]) {
      expect(await reload(home, statement.id)).toMatchObject({
        status: 'failed',
        statusDetail: STATEMENT_ACCOUNT_REMOVED_MESSAGE,
      })
      expect(await linesOf(home, statement.id)).toHaveLength(0)
    }
    expect(await noticesFor(home.owner.id)).toHaveLength(2)
  })

  it('reconciliation failure → needs_review with detail', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    const result = savingsResult({ start: '2026-03-01', end: '2026-03-31' }, 200_000, [
      ['2026-03-04', 'UPI-PHARMACY-meds@okbank-PAY', 31_200, 'debit'],
    ])
    stubParser({
      kind: 'parsed',
      result: {
        ...result,
        reconciliation: {
          ok: false,
          checks: [
            {
              name: 'balance_equation',
              expected_minor: 168_800,
              actual_minor: 167_566,
              difference_minor: -1234,
            },
          ],
        },
      },
    })

    await importStatement(home.tenant.id, statement.id)

    const after = await reload(home, statement.id)
    expect(after.status).toBe('needs_review')
    expect(after.statusDetail).toBe(
      'The closing balance is off by ₹12.34. Review the transactions against the PDF.'
    )
    expect(after.importedCount).toBe(1)
  })

  it('a detail names the first failing check and counts the rest, ignoring passing ones', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    const result = savingsResult({ start: '2026-03-01', end: '2026-03-31' }, 0, [
      ['2026-03-04', 'SALARY', 1000, 'credit'],
    ])
    stubParser({
      kind: 'parsed',
      result: {
        ...result,
        reconciliation: {
          ok: false,
          checks: [
            check('debit_total', 50),
            check('debit_count', 2),
            check('credit_total', 0),
            check('balance_equation', 150),
          ],
        },
      },
    })

    await importStatement(home.tenant.id, statement.id)

    const after = await reload(home, statement.id)
    expect(after.statusDetail).toBe(
      'The debit count is off by 2 lines. One other check is off too. Review the transactions against the PDF.'
    )
  })

  it('out-of-order upload adds chain checks to both statements', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card')
    const feb = cardResult({ start: '2026-01-21', end: '2026-02-20' }, 100_000, [
      { date: '2026-01-25', description: 'BOOK DEPOT', amountMinor: 40_000 },
    ])
    // Feb closes at 1,400.00; March prints 1,500.00 as its previous dues.
    const marchOff = cardResult({ start: '2026-02-21', end: '2026-03-20' }, 150_000, [
      { date: '2026-02-25', description: 'FUEL STATION', amountMinor: 90_000 },
    ])
    const march = await addStatement(home, accountId)
    stubParser({ kind: 'parsed', result: marchOff })
    await importStatement(home.tenant.id, march.id)
    expect(await statusOf(home, march.id)).toBe('imported')

    const february = await addStatement(home, accountId)
    stubParser({ kind: 'parsed', result: feb })
    await importStatement(home.tenant.id, february.id)

    const febAfter = await reload(home, february.id)
    const marchAfter = await reload(home, march.id)
    expect(checkNamed(febAfter, 'chain_next')).toMatchObject({
      ok: false,
      difference_minor: 10_000,
    })
    expect(checkNamed(marchAfter, 'chain_previous')).toMatchObject({
      ok: false,
      difference_minor: 10_000,
    })
    expect(febAfter.status).toBe('needs_review')
    expect(marchAfter.status).toBe('needs_review')
    expect(marchAfter.statusDetail).toBe(
      'The opening balance against the previous statement is off by ₹100. Review the transactions against the PDF.'
    )

    // Equal: a second household whose March prints February's total due.
    const other = await household()
    const otherAccount = await addAccount(other, 'credit_card')
    const marchOn = cardResult({ start: '2026-02-21', end: '2026-03-20' }, 140_000, [
      { date: '2026-02-25', description: 'FUEL STATION', amountMinor: 90_000 },
    ])
    const otherMarch = await addStatement(other, otherAccount)
    stubParser({ kind: 'parsed', result: marchOn })
    await importStatement(other.tenant.id, otherMarch.id)
    const otherFeb = await addStatement(other, otherAccount)
    stubParser({ kind: 'parsed', result: feb })
    await importStatement(other.tenant.id, otherFeb.id)

    const okFeb = await reload(other, otherFeb.id)
    const okMarch = await reload(other, otherMarch.id)
    expect(checkNamed(okFeb, 'chain_next')).toMatchObject({ ok: true, difference_minor: 0 })
    expect(checkNamed(okMarch, 'chain_previous')).toMatchObject({ ok: true, difference_minor: 0 })
    expect(okFeb.status).toBe('imported')
    expect(okMarch.status).toBe('imported')
  })

  it('a missing card month skips the chain check', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card')
    const january = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: cardResult({ start: '2025-12-21', end: '2026-01-20' }, 0, [
        { date: '2025-12-25', description: 'BOOK DEPOT', amountMinor: 40_000 },
      ]),
    })
    await importStatement(home.tenant.id, january.id)
    const march = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: cardResult({ start: '2026-02-21', end: '2026-03-20' }, 999_900, [
        { date: '2026-02-25', description: 'FUEL STATION', amountMinor: 90_000 },
      ]),
    })
    await importStatement(home.tenant.id, march.id)

    expect(checkNamed(await reload(home, march.id), 'chain_previous')).toBeUndefined()
    expect(await statusOf(home, march.id)).toBe('imported')
  })

  it('cardholder name maps to member', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card')
    const statement = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: cardResult({ start: '2026-01-21', end: '2026-02-20' }, 0, [
        {
          date: '2026-01-22',
          description: 'BOOK DEPOT',
          amountMinor: 10_000,
          cardholder: 'ASHA RAO',
        },
        {
          date: '2026-01-23',
          description: 'FUEL STATION',
          amountMinor: 20_000,
          cardholder: 'Ravi  Rao',
        },
        {
          date: '2026-01-24',
          description: 'CAFE',
          amountMinor: 30_000,
          cardholder: 'SOMEONE ELSE',
        },
        { date: '2026-01-25', description: 'CINEMA', amountMinor: 40_000 },
      ]),
    })

    await importStatement(home.tenant.id, statement.id)

    const lines = await linesOf(home, statement.id)
    const members = Object.fromEntries(lines.map((line) => [line.merchant, line.memberId]))
    expect(members).toEqual({
      'BOOK DEPOT': home.ownerMemberId,
      'FUEL STATION': home.partnerMemberId,
      CAFE: home.ownerMemberId,
      CINEMA: home.ownerMemberId,
    })
  })

  it('finance charge line flagged interest', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card')
    const statement = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: cardResult({ start: '2026-01-21', end: '2026-02-20' }, 1_000_000, [
        { date: '2026-02-20', description: 'FINANCE CHARGES', amountMinor: 123_400 },
        {
          date: '2026-02-20',
          description: 'IGST-VPS2602201234-RATE 18.0 -27 (Ref# 00000000000000000000001)',
          amountMinor: 22_212,
        },
        { date: '2026-02-10', description: 'CONSOLIDATED FCY MARKUP FEE', amountMinor: 3500 },
        { date: '2026-02-11', description: '1% on all DCC Transaction', amountMinor: 1200 },
        {
          date: '2026-02-12',
          description: 'ONLINE SHOP REFUND',
          amountMinor: 50_000,
          direction: 'credit',
        },
        {
          date: '2026-02-01',
          description: 'CREDIT CARD PAYMENT NETBANKING',
          amountMinor: 1_000_000,
          direction: 'credit',
        },
        { date: '2026-02-02', description: 'BOOK DEPOT', amountMinor: 10_000 },
      ]),
    })

    await importStatement(home.tenant.id, statement.id)

    const lines = await linesOf(home, statement.id)
    const flags = lines.map((line) => [line.description, line.flags])
    expect(Object.fromEntries(flags)).toEqual({
      'FINANCE CHARGES': ['interest'],
      'IGST-VPS2602201234-RATE 18.0 -27 (Ref# 00000000000000000000001)': ['fee'],
      'CONSOLIDATED FCY MARKUP FEE': ['fee'],
      '1% on all DCC Transaction': ['fee'],
      'ONLINE SHOP REFUND': ['refund'],
      'CREDIT CARD PAYMENT NETBANKING': ['transfer'],
      'BOOK DEPOT': [],
    })
  })

  it('uploader gets one notification', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 700_000, [
        ['2026-01-02', 'UPI-CORNER TEA-tea@okbank-PAY', 2000, 'debit'],
        ['2026-01-03', 'UPI-CORNER TEA-tea@okbank-PAY', 3500, 'debit'],
      ]),
    })

    await importStatement(home.tenant.id, statement.id, { runId: 'job-1' })

    const notices = await noticesFor(home.owner.id)
    expect(notices).toHaveLength(1)
    const [notice] = notices
    expect(notice).toMatchObject({
      type: 'finance_statement_imported',
      title: 'Statement imported',
      body: 'Joint Savings, 1 January 2026 to 31 January 2026: 2 new transactions.',
    })
    expect(await noticesFor(home.partner.id)).toHaveLength(0)
    if (!notice?.email) throw new Error('expected the notice to carry its email')
    const rendered = renderForMessage(notice.email)
    expect(rendered.text).toContain('added 2 new transactions')
    for (const text of [rendered.text, notice.body]) {
      expect(text).not.toMatch(/₹|CORNER|TEA|20\.00|7,000/)
    }
  })

  it('a card statement with finance charges alerts both members once, without a line in the notice', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card')
    const statement = await addStatement(home, accountId)
    const result = cardResult({ start: '2026-01-21', end: '2026-02-20' }, 0, [
      { date: '2026-02-01', description: 'BOOK DEPOT', amountMinor: 120_000 },
      { date: '2026-02-20', description: 'FINANCE CHARGES', amountMinor: 440_000 },
    ])
    stubParser({
      kind: 'parsed',
      result: { ...result, summary: { ...result.summary, finance_charges_minor: 440_000 } },
    })

    await importStatement(home.tenant.id, statement.id, { runId: 'job-interest' })

    const alerts = await sql<{ dedupeKey: string }[]>`
      select dedupe_key as "dedupeKey" from finance_alerts where tenant_id = ${home.tenant.id}`
    expect(alerts).toEqual([{ dedupeKey: `interest:${statement.id}` }])
    for (const user of [home.owner, home.partner]) {
      const notices = await noticesFor(user.id)
      const interest = notices.filter((data) => data.type === 'finance_card_interest_charged')
      expect(interest).toHaveLength(1)
      expect(interest[0]?.body).toContain('₹4,400')
      expect(interest[0]?.body).not.toMatch(/BOOK|DEPOT|FINANCE CHARGES/)
    }
  })

  it('an ICICI card statement chains after the previous one and alerts on its interest', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card', 'icici')
    const january = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: {
        ...cardResult({ start: '2025-12-21', end: '2026-01-20' }, 0, [
          { date: '2025-12-25', description: 'FAKESHOP', amountMinor: 400_000 },
        ]),
        format: 'icici_credit_card',
      },
    })
    await importStatement(home.tenant.id, january.id)
    expect(await statusOf(home, january.id)).toBe('imported')

    // January closes at 4,000.00; February prints it as its previous dues.
    const february = await addStatement(home, accountId)
    const result = cardResult({ start: '2026-01-21', end: '2026-02-20' }, 400_000, [
      { date: '2026-02-01', description: 'FAKESHOP', amountMinor: 120_000 },
      { date: '2026-02-20', description: 'Interest Charges', amountMinor: 100_000 },
    ])
    stubParser({
      kind: 'parsed',
      result: {
        ...result,
        format: 'icici_credit_card',
        summary: { ...result.summary, finance_charges_minor: 100_000 },
        // ICICI's purchases line splits a few rupees from its debits; the parser still passes the net.
        reconciliation: {
          ok: true,
          checks: [...result.reconciliation.checks, check('purchases_vs_debits', 5000)],
        },
      },
    })

    await importStatement(home.tenant.id, february.id, { runId: 'job-icici' })

    const after = await reload(home, february.id)
    expect(after.status).toBe('imported')
    expect(checkNamed(after, 'chain_previous')).toMatchObject({ ok: true, difference_minor: 0 })
    const alerts = await sql<{ dedupeKey: string }[]>`
      select dedupe_key as "dedupeKey" from finance_alerts where tenant_id = ${home.tenant.id}`
    expect(alerts).toEqual([{ dedupeKey: `interest:${february.id}` }])
    const notices = await noticesFor(home.owner.id)
    const interest = notices.find((data) => data.type === 'finance_card_interest_charged')
    expect(interest?.body).toContain('₹1,000')
  })

  it('a statement whose totals are off tells the uploader without an amount', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    const result = savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 0, [
      ['2026-01-02', 'SALARY', 1000, 'credit'],
    ])
    stubParser({
      kind: 'parsed',
      result: {
        ...result,
        reconciliation: {
          ok: false,
          checks: [
            {
              name: 'credit_total',
              expected_minor: 2000,
              actual_minor: 1000,
              difference_minor: -1000,
            },
          ],
        },
      },
    })

    await importStatement(home.tenant.id, statement.id)

    const [notice, ...rest] = await noticesFor(home.owner.id)
    expect(rest).toHaveLength(0)
    expect(notice?.type).toBe('finance_statement_needs_attention')
    if (!notice?.email) throw new Error('expected the notice to carry its email')
    expect(renderForMessage(notice.email).text).not.toContain('₹')
    expect(notice.body).not.toContain('₹')
  })

  it('deleting a statement deletes its transactions', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const statement = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 0, [
        ['2026-01-02', 'SALARY', 1000, 'credit'],
        ['2026-01-03', 'RENT', 500, 'debit'],
      ]),
    })
    await importStatement(home.tenant.id, statement.id)
    expect(await linesOf(home, statement.id)).toHaveLength(2)

    await statementRepository.delete(home.tenant.id, statement.id)

    const [counted] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_transactions where statement_id = ${statement.id}`
    expect(counted?.count).toBe(0)
  })

  it('deleting a statement no other statement overlaps removes all its rows', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const january = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 0, [
        ['2026-01-02', 'SALARY', 1000, 'credit'],
        ['2026-01-03', 'RENT', 500, 'debit'],
      ]),
    })
    await importStatement(home.tenant.id, january.id)
    const february = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-02-01', end: '2026-02-28' }, 500, [
        ['2026-02-02', 'SALARY', 1000, 'credit'],
      ]),
    })
    await importStatement(home.tenant.id, february.id)

    await deleteStatement({ userId: home.owner.id }, home.tenant.id, january.id)

    expect(await accountLines(accountId)).toEqual([['2026-02-02', february.id]])
  })

  it('deleting Jan–Nov after Apr–Nov keeps the Apr–Nov rows, now owned by Apr–Nov', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const full = savingsResult({ start: '2026-01-01', end: '2026-11-30' }, 1_000_000, YEAR_LINES)
    const first = await addStatement(home, accountId)
    stubParser({ kind: 'parsed', result: full })
    await importStatement(home.tenant.id, first.id)
    const marchClose = full.transactions[5]?.balance_minor ?? 0
    const second = await addStatement(home, accountId)
    stubParser({
      kind: 'parsed',
      result: savingsResult(
        { start: '2026-04-01', end: '2026-11-30' },
        marchClose,
        YEAR_LINES.slice(6)
      ),
    })
    await importStatement(home.tenant.id, second.id)
    expect(await importedCountOf(home, second.id)).toBe(0)

    await deleteStatement({ userId: home.owner.id }, home.tenant.id, first.id)

    const lines = await accountLines(accountId)
    expect(lines).toHaveLength(YEAR_LINES.length - 6)
    expect(lines.every(([postedOn]) => postedOn >= '2026-04-01')).toBe(true)
    expect(lines.every(([, statementId]) => statementId === second.id)).toBe(true)
    // importedCount reads as what that import added, so a handed-over line does not change it.
    expect(await reload(home, second.id)).toMatchObject({ status: 'imported', importedCount: 0 })
  })

  it('deleting a middle card month clears the chain checks on its neighbours and restores their status', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'credit_card')
    const months = [
      cardResult({ start: '2025-12-21', end: '2026-01-20' }, 0, [
        { date: '2025-12-25', description: 'BOOK DEPOT', amountMinor: 40_000 },
      ]),
      // February prints the wrong previous dues and closes off March's opening.
      cardResult({ start: '2026-01-21', end: '2026-02-20' }, 99_900, [
        { date: '2026-01-25', description: 'FUEL STATION', amountMinor: 10_000 },
      ]),
      cardResult({ start: '2026-02-21', end: '2026-03-20' }, 40_000, [
        { date: '2026-02-25', description: 'CINEMA', amountMinor: 5000 },
      ]),
    ]
    const ids: string[] = []
    for (const result of months) {
      const statement = await addStatement(home, accountId)
      stubParser({ kind: 'parsed', result })
      await importStatement(home.tenant.id, statement.id)
      ids.push(statement.id)
    }
    const [januaryId = '', februaryId = '', marchId = ''] = ids
    expect(await statusOf(home, januaryId)).toBe('needs_review')
    expect(await statusOf(home, marchId)).toBe('needs_review')

    await deleteStatement({ userId: home.owner.id }, home.tenant.id, februaryId)

    for (const id of [januaryId, marchId]) {
      const after = await reload(home, id)
      expect(after).toMatchObject({ status: 'imported', statusDetail: null })
      expect(checkNamed(after, 'chain_next')).toBeUndefined()
      expect(checkNamed(after, 'chain_previous')).toBeUndefined()
      expect(after.reconciliation).toMatchObject({ ok: true })
    }
    const remaining = await accountLines(accountId)
    expect(remaining.map(([postedOn]) => postedOn)).toEqual(['2025-12-25', '2026-02-25'])
  })
})

/**
 * Import a savings statement with one card bill payment and a card
 * statement with the matching credit.
 * @param home - The household.
 * @returns The two accounts and two statements.
 */
async function importBillPair(home: Household) {
  const savingsId = await addAccount(home, 'savings')
  const cardId = await addAccount(home, 'credit_card')
  const savings = await addStatement(home, savingsId)
  stubParser({
    kind: 'parsed',
    result: savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 5_000_000, [
      ['2026-01-06', 'IBBILLPAYDR-HDFCVI-400000XXXXXX8406', 1_200_000, 'debit'],
    ]),
  })
  await importStatement(home.tenant.id, savings.id)
  const card = await addStatement(home, cardId)
  stubParser({
    kind: 'parsed',
    result: cardResult({ start: '2025-12-21', end: '2026-01-20' }, 1_200_000, [
      {
        date: '2026-01-06',
        description: 'CREDIT CARD PAYMENT',
        amountMinor: 1_200_000,
        direction: 'credit',
      },
    ]),
  })
  await importStatement(home.tenant.id, card.id)
  return { savingsId, cardId, savings, card }
}

/**
 * A line's group and flags.
 * @param home - The household.
 * @param statementId - The statement holding one line.
 * @returns The group and flags.
 */
async function markOf(home: Household, statementId: string) {
  const [line] = await linesOf(home, statementId)
  return { group: line?.transferGroupId ?? null, flags: [...(line?.flags ?? [])].toSorted() }
}

describe('transfer matching wiring', () => {
  it('an import links the bill payment pair', async () => {
    const home = await household()
    const { savings, card } = await importBillPair(home)
    const paid = await markOf(home, savings.id)
    const received = await markOf(home, card.id)
    expect(paid.group).not.toBeNull()
    expect(paid.group).toBe(received.group)
    expect(paid.flags).toEqual(['card_payment', 'transfer'])
    expect(received.flags).toEqual(['transfer'])
  })

  it('deleting the card statement frees the savings line', async () => {
    const home = await household()
    const { savings, card } = await importBillPair(home)
    await deleteStatement({ userId: home.owner.id }, home.tenant.id, card.id)
    expect(await markOf(home, savings.id)).toEqual({
      group: null,
      flags: ['card_payment', 'transfer'],
    })
  })

  it('deleting the savings account releases the card credit, which stays a transfer', async () => {
    const home = await household()
    const { savingsId, card } = await importBillPair(home)
    await deleteAccount({ userId: home.owner.id }, home.tenant.id, savingsId)
    expect(await markOf(home, card.id)).toEqual({ group: null, flags: ['transfer'] })
  })

  it('a failing matching pass does not fail the import or the notice', async () => {
    const home = await household()
    const savingsId = await addAccount(home, 'savings')
    const statement = await addStatement(home, savingsId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 500_000, [
        ['2026-01-06', 'IBBILLPAYDR-HDFCCC', 1000, 'debit'],
      ]),
    })
    vi.spyOn(FinanceTransactionRepository.prototype, 'lockMatching').mockRejectedValue(
      new Error('boom')
    )
    await importStatement(home.tenant.id, statement.id)
    expect(await statusOf(home, statement.id)).toBe('imported')
    expect(await noticesFor(home.owner.id)).toHaveLength(1)
    const bill = await addStatement(home, savingsId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-02-01', end: '2026-02-28' }, 499_000, [
        ['2026-02-06', 'RENT', 1000, 'debit'],
      ]),
    })
    await importStatement(home.tenant.id, bill.id)
    await deleteStatement({ userId: home.owner.id }, home.tenant.id, bill.id)
    expect(await statusOf(home, statement.id)).toBe('imported')
  })
})

/**
 * A statement's single line's category name.
 * @param home - The household.
 * @param statementId - The statement holding one line.
 * @returns The name, or null when the line has no category.
 */
async function categoryNameOf(home: Household, statementId: string): Promise<string | null> {
  const [line] = await linesOf(home, statementId)
  const [row] = await sql<{ name: string }[]>`
    select name from finance_categories where id = ${line?.categoryId ?? ''} and tenant_id = ${home.tenant.id}`
  return row?.name ?? null
}

describe('categorisation wiring', () => {
  it('an import categorises after matching, so a bill payment reads as Transfers', async () => {
    const home = await household()
    const { savings, card } = await importBillPair(home)
    expect(await categoryNameOf(home, savings.id)).toBe('Transfers')
    expect(await categoryNameOf(home, card.id)).toBe('Transfers')
  })

  it('deleting the savings account leaves the card bill credit in Transfers', async () => {
    const home = await household()
    const { savingsId, card } = await importBillPair(home)
    await deleteAccount({ userId: home.owner.id }, home.tenant.id, savingsId)
    expect(await categoryNameOf(home, card.id)).toBe('Transfers')
  })

  it('a failing categorisation pass does not fail the import or the notice', async () => {
    const home = await household()
    const savingsId = await addAccount(home, 'savings')
    const statement = await addStatement(home, savingsId)
    stubParser({
      kind: 'parsed',
      result: savingsResult({ start: '2026-01-01', end: '2026-01-31' }, 500_000, [
        ['2026-01-06', 'SWIGGY ORDER', 1000, 'debit'],
      ]),
    })
    vi.spyOn(FinanceCategoryRepository.prototype, 'listByTenant').mockRejectedValue(
      new Error('boom')
    )
    await importStatement(home.tenant.id, statement.id)
    expect(await statusOf(home, statement.id)).toBe('imported')
    expect(await noticesFor(home.owner.id)).toHaveLength(1)
  })
})
