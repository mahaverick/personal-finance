/**
 * @file The statement import: reads an uploaded PDF through the parser,
 * stores its lines once per account, chains its balances to the account's
 * neighbouring statements, and tells the uploader how it went.
 *
 * `importStatement` runs in three phases. A short write moves the statement
 * to `parsing`. The storage read, the password and the parser call (up to
 * 90 seconds) run with no transaction open. One transaction then locks the
 * account row (which serialises imports of one account), then the statement
 * row, inserts the lines, writes the chain checks on both neighbours, and
 * sets the status. A parser answer that will not change on a retry sets its
 * status and returns; one that can (a 500, the network, a timeout, storage)
 * throws, so the job retries, and only the job's last failure marks the
 * statement `failed` (`markImportFailed`). No log, notice or email carries
 * a password or a description. The uploader's notice carries counts only;
 * a card statement's interest alert (`card-alert.service.ts`) states its
 * amounts, never a line.
 */
import { randomUUID, createHash } from 'node:crypto'
import { UnrecoverableError } from 'bullmq'
import { z } from 'zod'
import {
  HOLDINGS_REVIEW_EMAIL_MESSAGE,
  HOLDINGS_FORMATS,
  STATEMENT_ACCOUNT_MISMATCH_MESSAGE,
  STATEMENT_ACCOUNT_REMOVED_MESSAGE,
  STATEMENT_FAILED_MESSAGES,
  STATEMENT_PASSWORD_NEEDED_MESSAGE,
  STATEMENT_REVIEW_EMAIL_MESSAGE,
  STATEMENT_UNSUPPORTED_MESSAGE,
  type FinanceStatementStatus,
  type FinanceTransactionFlag,
  type ParserDecisiveCode,
  type StatementFailureReason,
} from '@/constants/finance.constants'
import type { FinanceAccount } from '@/database/models/finance-account.model'
import type { FinanceStatement } from '@/database/models/finance-statement.model'
import type { NewFinanceTransaction } from '@/database/models/finance-transaction.model'
import { addNotificationJob } from '@/jobs/notification.job'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import {
  FinanceStatementRepository,
  type StatementStatusChanges,
} from '@/repositories/finance-statement.repository'
import { FinanceTransactionRepository } from '@/repositories/finance-transaction.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { UserRepository } from '@/repositories/user.repository'
import { withTransaction, type DbTransaction } from '@/services/database.service'
import {
  getAccountPassword,
  resolveMemberByStatementName,
} from '@/services/finance/account.service'
import { alertCardInterestQuietly } from '@/services/finance/card-alert.service'
import { reconcileQuietly } from '@/services/finance/finance-reconcile.service'
import { storeHoldingsImport } from '@/services/finance/holdings-import.service'
import {
  parseStatement,
  type ParsedCheck,
  type ParseResult,
} from '@/services/finance/parser-client.service'
import { appNameFor, MISSING_FIRST_NAME_FALLBACK } from '@/services/frontend-links.service'
import { logger } from '@/services/logger.service'
import { getObject } from '@/services/object-storage.service'
import { formatDateInZone } from '@/utilities/date-text.utilities'
import {
  cardLineFlags,
  savingsLineFlags,
  fingerprintBase,
  normaliseMerchant,
  normaliseTime,
  transactionFingerprint,
} from '@/utilities/finance-transaction.utilities'
import { formatRupees } from '@/utilities/money-text.utilities'

const accountRepository = new FinanceAccountRepository()
const statementRepository = new FinanceStatementRepository()
const transactionRepository = new FinanceTransactionRepository()
const userRepository = new UserRepository()
const membershipRepository = new UserMembershipRepository()

/**
 * The largest difference, in paise, a balance check accepts: a card's total
 * due prints rounded, and the parser's own checks allow the same.
 */
const CHECK_TOLERANCE_MINOR = 100

/**
 * The card checks the parser reports for information only: HDFC's summary
 * splits a few rupees between its columns differently while the net matches,
 * and so does ICICI's purchases line against its debits.
 */
const INFORMATIONAL_CHECKS: ReadonlySet<string> = new Set([
  'debits_vs_purchases_plus_finance',
  'credits_vs_payments',
  'purchases_vs_debits',
])

/**
 * Milliseconds in a day, for the gap between two periods.
 */
const MS_PER_DAY = 86_400_000

/**
 * One check as a statement's `reconciliation` stores it. A chain check
 * carries its own `ok`; a parser check is judged by the parser's verdict.
 */
const storedCheckSchema = z.object({
  name: z.string(),
  expected_minor: z.number(),
  actual_minor: z.number(),
  difference_minor: z.number(),
  ok: z.boolean().optional(),
  /**
   * For a chain check, the neighbouring statement it compares with.
   */
  statement_id: z.string().optional(),
})

/**
 * A statement's `reconciliation` as the import stores it: the parser's
 * checks and verdict (`parser_ok`), the chain checks, and `ok` over all of them.
 */
const storedReconciliationSchema = z.object({
  ok: z.boolean(),
  parser_ok: z.boolean(),
  checks: z.array(storedCheckSchema),
})

/**
 * One check as stored.
 */
type StoredCheck = z.infer<typeof storedCheckSchema>

/**
 * A statement's reconciliation as stored.
 */
type StoredReconciliation = z.infer<typeof storedReconciliationSchema>

/**
 * The names of the two checks that compare a statement with its neighbours.
 */
type ChainCheckName = 'chain_previous' | 'chain_next'

/**
 * Where a statement's opening and closing balances sit in its summary, and
 * when two periods of its layout follow each other.
 */
interface ChainRule {
  opening: string
  closing: string
  /**
   * Whether `later` follows `earlier` with nothing between them.
   */
  touches: (earlier: Period, later: Period) => boolean
}

/**
 * A statement period, as `YYYY-MM-DD` dates.
 */
interface Period {
  start: string
  end: string
}

/**
 * Days from one date to another.
 * @param from - The earlier date.
 * @param to - The later date.
 * @returns The difference in whole days; negative when `to` is earlier.
 */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY)
}

/**
 * The chain rule of a savings export, shared by every savings layout. An
 * export follows the previous one when it starts the next day, or after a
 * one-day gap; an overlapping export never chains.
 */
const SAVINGS_CHAIN_RULE: ChainRule = {
  opening: 'opening_minor',
  closing: 'closing_minor',
  touches: (earlier, later) => {
    const days = daysBetween(earlier.end, later.start)
    return days >= 1 && days <= 2
  },
}

/**
 * The chain rule of every card layout. A card statement follows the previous
 * one when it starts after it ends and its billing period ends at most 35
 * days later, so a missing month breaks the chain instead of failing it.
 */
const CARD_CHAIN_RULE: ChainRule = {
  opening: 'previous_dues_minor',
  closing: 'total_due_minor',
  touches: (earlier, later) =>
    daysBetween(earlier.end, later.start) >= 1 && daysBetween(earlier.end, later.end) <= 35,
}

/**
 * The chain rule of each layout.
 */
const CHAIN_RULES: Record<ParseResult['format'], ChainRule> = {
  hdfc_savings: SAVINGS_CHAIN_RULE,
  idfc_savings: SAVINGS_CHAIN_RULE,
  axis_savings: SAVINGS_CHAIN_RULE,
  hdfc_credit_card: CARD_CHAIN_RULE,
  icici_credit_card: CARD_CHAIN_RULE,
}

/**
 * How a parser rejection ends a statement.
 * @param code - The parser's code.
 * @returns The status and its detail.
 */
function rejectionStatus(code: ParserDecisiveCode): StatementStatusChanges {
  switch (code) {
    case 'password_required':
    case 'password_incorrect': {
      return { status: 'password_needed', statusDetail: STATEMENT_PASSWORD_NEEDED_MESSAGE }
    }
    case 'unsupported_format': {
      return { status: 'unsupported', statusDetail: STATEMENT_UNSUPPORTED_MESSAGE }
    }
    case 'unreadable_pdf':
    case 'too_many_pages':
    case 'parse_timeout':
    case 'file_too_large': {
      return { status: 'failed', statusDetail: STATEMENT_FAILED_MESSAGES[code] }
    }
  }
}

/**
 * Thrown when the parser or storage did not answer in a way a retry cannot
 * fix, so the job tries again.
 */
export class StatementImportRetryableError extends Error {
  override name = 'StatementImportRetryableError'
}

/**
 * Options of one import run.
 */
export interface ImportRunOptions {
  /**
   * The job that runs the import. Its notice is sent once per job, however
   * often an attempt reaches the end; defaults to a fresh id.
   */
  runId?: string
}

/**
 * Read one statement and store its lines. A statement that is gone, or no
 * longer waits on its job, is left alone.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @param options - The run's id, for its one notice.
 * @throws {StatementImportRetryableError} When the parser is unavailable, so the job retries.
 * @throws {HttpError} 503 `STORAGE_TIMEOUT` when the PDF could not be read in time, so the job retries.
 * @throws {UnrecoverableError} When the parser refused the request or answered with something that is not a statement.
 */
export async function importStatement(
  tenantId: string,
  statementId: string,
  options: ImportRunOptions = {}
): Promise<void> {
  const runId = options.runId ?? randomUUID()
  const claimed = await statementRepository.claimForParsing(tenantId, statementId)
  if (!claimed) return
  const account = await accountRepository.findLive(tenantId, claimed.accountId)
  if (!account) {
    await finishWithoutRows(
      claimed,
      { status: 'failed', statusDetail: STATEMENT_ACCOUNT_REMOVED_MESSAGE },
      runId
    )
    return
  }
  const file = await getObject(claimed.fileKey)
  const password = await getAccountPassword(tenantId, account.id)
  const outcome = await parseStatement({
    file,
    password,
    expectedFormat: account.statementFormat,
  })
  if (outcome.kind === 'unavailable') {
    throw new StatementImportRetryableError(`The parser is unavailable (${outcome.reason}).`)
  }
  if (outcome.kind === 'rejected') {
    if (outcome.code === 'invalid') {
      throw new UnrecoverableError(
        `The parser refused the statement (status ${String(outcome.status)}).`
      )
    }
    await finishWithoutRows(claimed, rejectionStatus(outcome.code), runId)
    return
  }
  const result = outcome.result
  if (result.kind === 'holdings') {
    // No lines, chain or card alert: the snapshot is the whole import.
    const stored = await withTransaction((tx) =>
      storeHoldingsImport(tx, tenantId, statementId, result)
    )
    if (stored) await notifyUploader(stored, runId)
    return
  }
  if (lastFour(result.account_mask) !== account.numberMask) {
    await finishWithoutRows(
      claimed,
      { status: 'account_mismatch', statusDetail: STATEMENT_ACCOUNT_MISMATCH_MESSAGE },
      runId
    )
    return
  }
  const members = await cardholderMembers(tenantId, account, result)
  const stored = await withTransaction((tx) =>
    storeImport(tx, tenantId, statementId, result, members)
  )
  if (!stored) return
  if (!stored.isStored) {
    await notifyUploader(stored.statement, runId)
    return
  }
  await afterImport(tenantId, stored.transactionIds, { statement: stored.statement, runId })
}

/**
 * The last four digits of a printed account or card number.
 * @param mask - The number as the parser read it, such as `1234` or `400000XXXXXX8406`.
 * @returns Its last four characters.
 */
function lastFour(mask: string): string {
  return mask.slice(-4)
}

/**
 * Set a statement's status after no line was stored, and tell its uploader.
 * Only a statement still waiting on its job changes.
 * @param statement - The statement as claimed.
 * @param changes - The status and its detail.
 * @param runId - The job's id, for the notice's dedupe.
 */
async function finishWithoutRows(
  statement: FinanceStatement,
  changes: StatementStatusChanges,
  runId: string
): Promise<void> {
  const updated = await statementRepository.setStatusIfPending(
    statement.tenantId,
    statement.id,
    changes
  )
  if (updated) await notifyUploader(updated, runId)
}

/**
 * Mark a statement `failed` after its job's last attempt failed, and tell its
 * uploader. A statement that finished or was deleted meanwhile is left alone.
 * Never throws: it runs in a Worker's `failed` handler.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @param reason - `rejected` when the parser refused it, `exhausted` when every attempt failed.
 * @param runId - The job's id, for the notice's dedupe.
 */
export async function markImportFailed(
  tenantId: string,
  statementId: string,
  reason: Extract<StatementFailureReason, 'rejected' | 'exhausted'>,
  runId: string
): Promise<void> {
  try {
    const updated = await statementRepository.setStatusIfPending(tenantId, statementId, {
      status: 'failed',
      statusDetail: STATEMENT_FAILED_MESSAGES[reason],
    })
    if (updated) await notifyUploader(updated, runId)
  } catch (error) {
    logger.error('A statement could not be marked failed after its last import attempt', {
      error,
      statementId,
    })
  }
}

/**
 * The member each line belongs to: the account's owner (null for a joint
 * account), or on a card the person whose statement name the line's
 * cardholder header prints, when exactly one person prints it.
 * @param tenantId - The household.
 * @param account - The account.
 * @param result - The parsed statement.
 * @returns The member id for each cardholder name; a line without one takes the owner.
 */
async function cardholderMembers(
  tenantId: string,
  account: FinanceAccount,
  result: ParseResult
): Promise<Map<string, string | null>> {
  const members = new Map<string, string | null>()
  if (account.kind !== 'credit_card') return members
  for (const line of result.transactions) {
    if (line.cardholder === null || members.has(line.cardholder)) continue
    const member = await resolveMemberByStatementName(tenantId, line.cardholder)
    members.set(line.cardholder, member?.id ?? account.ownerMemberId)
  }
  return members
}

/**
 * The rows of a parsed statement, each with its fingerprint.
 * @param account - The account.
 * @param statementId - The statement.
 * @param result - The parsed statement.
 * @param members - The member of each cardholder name.
 * @returns The rows, in the parser's order.
 */
function buildRows(
  account: FinanceAccount,
  statementId: string,
  result: ParseResult,
  members: Map<string, string | null>
): NewFinanceTransaction[] {
  const isCard = account.kind === 'credit_card'
  const occurrences = new Map<string, number>()
  return result.transactions.map((line) => {
    const merchant = normaliseMerchant(line.description)
    const postedAt = normaliseTime(line.time)
    const base = fingerprintBase({
      accountId: account.id,
      postedOn: line.date,
      postedAt,
      direction: line.direction,
      amountMinor: line.amount_minor,
      reference: line.reference,
      balanceMinor: line.balance_minor,
      merchant,
    })
    const occurrence = occurrences.get(base) ?? 0
    occurrences.set(base, occurrence + 1)
    const flags: FinanceTransactionFlag[] = isCard
      ? cardLineFlags(line.description, line.direction)
      : savingsLineFlags(line.description, line.direction)
    const memberId =
      line.cardholder === null
        ? account.ownerMemberId
        : (members.get(line.cardholder) ?? account.ownerMemberId)
    return {
      tenantId: account.tenantId,
      accountId: account.id,
      statementId,
      memberId,
      postedOn: line.date,
      postedAt,
      description: line.description,
      merchant,
      amountMinor: line.amount_minor,
      direction: line.direction,
      reference: line.reference,
      balanceMinor: line.balance_minor,
      isInternational: line.is_international,
      fingerprint: transactionFingerprint(base, occurrence),
      flags,
    }
  })
}

/**
 * A statement's stored reconciliation, read defensively.
 * @param value - The jsonb column.
 * @returns The reconciliation, or undefined when it is missing or not in the import's shape.
 */
function readReconciliation(value: unknown): StoredReconciliation | undefined {
  const parsed = storedReconciliationSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/**
 * A summary amount, when the summary holds a whole number under the key.
 * @param summary - The statement's summary.
 * @param key - The field.
 * @returns The paise, or undefined.
 */
function summaryAmount(summary: Record<string, unknown> | null, key: string): number | undefined {
  const value = summary?.[key]
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined
}

/**
 * Whether a check passes: a chain check by its own `ok`, a parser check by
 * the parser's verdict.
 * @param check - The check.
 * @param isParserOk - The parser's verdict.
 * @returns True when it passes.
 */
function isCheckPassing(check: StoredCheck, isParserOk: boolean): boolean {
  return check.ok ?? isParserOk
}

/**
 * A reconciliation with one chain check set, replacing an earlier check of
 * the same name, and `ok` recomputed.
 * @param reconciliation - The stored reconciliation.
 * @param check - The chain check.
 * @returns The new reconciliation.
 */
function withChainCheck(
  reconciliation: StoredReconciliation,
  check: StoredCheck
): StoredReconciliation {
  const checks = [...reconciliation.checks.filter((each) => each.name !== check.name), check]
  return {
    parser_ok: reconciliation.parser_ok,
    checks,
    ok: checks.every((each) => isCheckPassing(each, reconciliation.parser_ok)),
  }
}

/**
 * The chain check between two statements: the later one's opening against
 * the earlier one's closing.
 * @param name - Which side of the statement the check is stored on.
 * @param closing - The earlier statement's closing, in paise.
 * @param opening - The later statement's opening, in paise.
 * @param otherId - The neighbouring statement the check compares with.
 * @returns The check.
 */
function chainCheck(
  name: ChainCheckName,
  closing: number,
  opening: number,
  otherId: string
): StoredCheck {
  const difference = opening - closing
  return {
    name,
    statement_id: otherId,
    expected_minor: closing,
    actual_minor: opening,
    difference_minor: difference,
    ok: Math.abs(difference) <= CHECK_TOLERANCE_MINOR,
  }
}

/**
 * How a check is named in a status detail.
 */
const CHECK_LABELS: Readonly<Record<string, string>> = {
  balance_equation: 'closing balance',
  debit_total: 'debit total',
  credit_total: 'credit total',
  debit_count: 'debit count',
  credit_count: 'credit count',
  net: 'total due',
  chain_previous: 'opening balance against the previous statement',
  chain_next: 'closing balance against the next statement',
}

/**
 * The checks a reconciliation fails, the way a person should read them: a
 * failing chain check, and with a failing parser verdict, each parser check
 * that is off beyond the tolerance (exactly, for a count) and not informational.
 * @param reconciliation - The reconciliation.
 * @returns The failing checks.
 */
function failingChecks(reconciliation: StoredReconciliation): StoredCheck[] {
  return reconciliation.checks.filter((check) => {
    if (check.ok !== undefined) return !check.ok
    if (reconciliation.parser_ok || INFORMATIONAL_CHECKS.has(check.name)) return false
    const limit = check.name.endsWith('_count') ? 0 : CHECK_TOLERANCE_MINOR
    return Math.abs(check.difference_minor) > limit
  })
}

/**
 * The sentence that counts the failing checks a detail does not name.
 * @param count - How many more checks fail.
 * @returns The sentence with a leading space, or empty for none.
 */
function otherChecksSentence(count: number): string {
  if (count <= 0) return ''
  return count === 1
    ? ' One other check is off too.'
    : ` ${String(count)} other checks are off too.`
}

/**
 * The status detail of a statement whose checks don't all pass: the first
 * failing check and its difference in rupees (or lines, for a count).
 * @param failing - The failing checks.
 * @returns The detail.
 */
function reviewDetailMessage(failing: StoredCheck[]): string {
  const [first] = failing
  if (first === undefined) {
    return "This statement's totals don't add up. Review its transactions against the PDF."
  }
  const label = CHECK_LABELS[first.name] ?? first.name.replaceAll('_', ' ')
  const size = Math.abs(first.difference_minor)
  const difference = first.name.endsWith('_count')
    ? `${String(size)} ${size === 1 ? 'line' : 'lines'}`
    : `₹${formatRupees(size)}`
  const others = otherChecksSentence(failing.length - 1)
  return `The ${label} is off by ${difference}.${others} Review the transactions against the PDF.`
}

/**
 * The status and detail a reconciliation gives a stored statement.
 * @param reconciliation - The reconciliation.
 * @returns `imported` with no detail, or `needs_review` naming the check.
 */
function storedStatus(reconciliation: StoredReconciliation): {
  status: FinanceStatementStatus
  statusDetail: string | null
} {
  return reconciliation.ok
    ? { status: 'imported', statusDetail: null }
    : { status: 'needs_review', statusDetail: reviewDetailMessage(failingChecks(reconciliation)) }
}

/**
 * The statement just before and just after a period among an account's
 * stored statements, by the layout's chain rule: the latest that ends
 * before it touches, and the earliest that starts after it.
 * @param rule - The layout's chain rule.
 * @param period - This statement's period.
 * @param statementId - This statement, left out.
 * @param stored - The account's stored statements.
 * @returns The neighbours, either undefined.
 */
function neighboursOf(
  rule: ChainRule,
  period: Period,
  statementId: string,
  stored: FinanceStatement[]
): { previous: FinanceStatement | undefined; next: FinanceStatement | undefined } {
  let previous: FinanceStatement | undefined
  let next: FinanceStatement | undefined
  for (const candidate of stored) {
    if (candidate.id === statementId) continue
    if (candidate.periodStart === null || candidate.periodEnd === null) continue
    const other = { start: candidate.periodStart, end: candidate.periodEnd }
    if (rule.touches(other, period) && (previous?.periodEnd ?? '') < other.end) {
      previous = candidate
    }
    if (
      rule.touches(period, other) &&
      (next === undefined || other.start < (next.periodStart ?? ''))
    ) {
      next = candidate
    }
  }
  return { previous, next }
}

/**
 * Write a chain check onto a neighbour, and the neighbour's status from its
 * recomputed reconciliation.
 * @param tx - The import's transaction.
 * @param neighbour - The neighbouring statement.
 * @param check - Its chain check.
 */
async function updateNeighbour(
  tx: DbTransaction,
  neighbour: FinanceStatement,
  check: StoredCheck
): Promise<void> {
  const reconciliation = readReconciliation(neighbour.reconciliation)
  if (!reconciliation) return
  const updated = withChainCheck(reconciliation, check)
  await statementRepository.recordImport(
    neighbour.tenantId,
    neighbour.id,
    { reconciliation: updated, ...storedStatus(updated) },
    tx
  )
}

/**
 * What the import's transaction did.
 */
interface StoredImport {
  statement: FinanceStatement
  transactionIds: string[]
  isStored: boolean
}

/**
 * The import's transaction: lock the account and the statement, insert the
 * new lines, chain the balances with the neighbours, and set the status.
 * @param tx - The transaction.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @param result - The parsed statement.
 * @param members - The member of each cardholder name.
 * @returns The stored statement and the ids of the new lines; with `isStored` false, the statement marked `failed` because its account was removed meanwhile; undefined when the statement is gone or finished.
 */
async function storeImport(
  tx: DbTransaction,
  tenantId: string,
  statementId: string,
  result: ParseResult,
  members: Map<string, string | null>
): Promise<StoredImport | undefined> {
  const current = await statementRepository.findById(tenantId, statementId, tx)
  if (!current) return undefined
  // The account lock comes first: it serialises imports of one account, so neighbours are read once.
  const account = await accountRepository.lockLive(tenantId, current.accountId, tx)
  if (!account) {
    const failed = await statementRepository.setStatusIfPending(
      tenantId,
      statementId,
      { status: 'failed', statusDetail: STATEMENT_ACCOUNT_REMOVED_MESSAGE },
      tx
    )
    return failed && { statement: failed, transactionIds: [], isStored: false }
  }
  const statement = await statementRepository.lockById(tenantId, statementId, tx)
  if (statement?.status !== 'parsing') return undefined

  const transactionIds = await transactionRepository.insertNew(
    buildRows(account, statementId, result, members),
    tx
  )

  const rule = CHAIN_RULES[result.format]
  const period = { start: result.period.start, end: result.period.end }
  let reconciliation: StoredReconciliation = {
    ok: result.reconciliation.ok,
    parser_ok: result.reconciliation.ok,
    checks: result.reconciliation.checks.map((check: ParsedCheck) => ({ ...check })),
  }
  const opening = summaryAmount(result.summary, rule.opening)
  const closing = summaryAmount(result.summary, rule.closing)
  const stored = await statementRepository.listStoredByPeriod(tenantId, account.id, tx)
  const { previous, next } = neighboursOf(
    rule,
    period,
    statementId,
    stored.filter((each) => each.parserFormat === result.format)
  )
  const previousClosing = previous && summaryAmount(previous.summary, rule.closing)
  if (previous && previousClosing !== undefined && opening !== undefined) {
    reconciliation = withChainCheck(
      reconciliation,
      chainCheck('chain_previous', previousClosing, opening, previous.id)
    )
    await updateNeighbour(
      tx,
      previous,
      chainCheck('chain_next', previousClosing, opening, statementId)
    )
  }
  const nextOpening = next && summaryAmount(next.summary, rule.opening)
  if (next && nextOpening !== undefined && closing !== undefined) {
    reconciliation = withChainCheck(
      reconciliation,
      chainCheck('chain_next', closing, nextOpening, next.id)
    )
    await updateNeighbour(tx, next, chainCheck('chain_previous', closing, nextOpening, statementId))
  }

  const updated = await statementRepository.recordImport(
    tenantId,
    statementId,
    {
      ...storedStatus(reconciliation),
      periodStart: result.period.start,
      periodEnd: result.period.end,
      summary: result.summary,
      reconciliation,
      parserFormat: result.format,
      importedCount: transactionIds.length,
    },
    tx
  )
  if (!updated) return undefined
  return { statement: updated, transactionIds, isStored: true }
}

/**
 * Prepare a statement's delete, inside the delete's transaction and after
 * its account and statement locks: hand each of its lines to another stored
 * statement of the account whose period covers the line (the cascade then
 * removes only lines no other statement covers), and drop the chain checks
 * the account's other statements hold against it, recomputing their status.
 * @param tx - The delete's transaction, holding the account and statement locks.
 * @param statement - The statement being deleted.
 * @returns How many lines moved to another statement.
 */
export async function detachStatement(
  tx: DbTransaction,
  statement: FinanceStatement
): Promise<number> {
  const moved = await transactionRepository.reassignCovered(
    statement.tenantId,
    statement.accountId,
    statement.id,
    tx
  )
  const stored = await statementRepository.listStoredByPeriod(
    statement.tenantId,
    statement.accountId,
    tx
  )
  for (const other of stored) {
    if (other.id === statement.id) continue
    const reconciliation = readReconciliation(other.reconciliation)
    if (!reconciliation?.checks.some((check) => check.statement_id === statement.id)) continue
    const checks = reconciliation.checks.filter((check) => check.statement_id !== statement.id)
    const updated: StoredReconciliation = {
      parser_ok: reconciliation.parser_ok,
      checks,
      ok: checks.every((each) => isCheckPassing(each, reconciliation.parser_ok)),
    }
    await statementRepository.recordImport(
      other.tenantId,
      other.id,
      { reconciliation: updated, ...storedStatus(updated) },
      tx
    )
  }
  return moved
}

/**
 * What runs after an import commits, for its new lines: transfer matching and
 * categorisation join here, then the uploader's notice, then a card
 * statement's interest alert to every member. Never throws: the
 * lines are stored, and a retry would find the statement finished.
 * @param tenantId - The household.
 * @param transactionIds - The ids of the lines this import added.
 * @param context - The stored statement and the job's id, for the notice.
 * @param context.statement - The statement as stored.
 * @param context.runId - The job's id.
 */
async function afterImport(
  tenantId: string,
  transactionIds: string[],
  context: { statement: FinanceStatement; runId: string }
): Promise<void> {
  logger.info('Statement imported', {
    tenantId,
    statementId: context.statement.id,
    status: context.statement.status,
    imported: transactionIds.length,
  })
  await reconcileQuietly(tenantId, transactionIds, { useAi: true })
  await notifyUploader(context.statement, context.runId)
  await alertCardInterestQuietly(tenantId, context.statement.id)
}

/**
 * A period as a person reads it.
 * @param start - The first day, `YYYY-MM-DD`.
 * @param end - The last day, `YYYY-MM-DD`.
 * @returns For example "1 January 2026 to 31 March 2026".
 */
function periodText(start: string, end: string): string {
  return `${dayText(start)} to ${dayText(end)}`
}

/**
 * A date as a person reads it.
 * @param value - `YYYY-MM-DD`.
 * @returns For example "1 January 2026".
 */
function dayText(value: string): string {
  return formatDateInZone(new Date(`${value}T00:00:00Z`), 'UTC')
}

/**
 * The notice's in-app title for each status that needs the uploader.
 */
const ATTENTION_TITLES: Partial<Record<FinanceStatementStatus, string>> = {
  needs_review: 'Statement totals need review',
  password_needed: 'Statement needs its password',
  unsupported: 'Statement layout not supported',
  account_mismatch: 'Statement is for another account',
  failed: 'Statement import stopped',
}

/**
 * Tell the member who uploaded a statement how its import ended, in-app and
 * by email, once per job. Skipped when the uploader is gone or no longer in
 * the household. The notice names the account, the period and counts only.
 * Never throws: a lost notice must not undo a stored import.
 * @param statement - The statement as it ended.
 * @param runId - The job's id.
 */
async function notifyUploader(statement: FinanceStatement, runId: string): Promise<void> {
  try {
    const userId = statement.uploadedByUserId
    if (userId === null) return
    const [user, membership, account] = await Promise.all([
      userRepository.findById(userId),
      membershipRepository.findByUserAndTenant(userId, statement.tenantId),
      accountRepository.findIncludingDeleted(statement.tenantId, statement.accountId),
    ])
    if (!user?.active || !membership || !account) return
    const appName = appNameFor('web')
    const firstName = user.firstName ?? MISSING_FIRST_NAME_FALLBACK
    const dedupeKey = `statement-${createHash('sha256').update(runId).digest('hex').slice(0, 40)}`
    const metadata = { statementId: statement.id, accountId: account.id, status: statement.status }
    const isHoldings =
      statement.parserFormat !== null &&
      (HOLDINGS_FORMATS as readonly string[]).includes(statement.parserFormat)
    if (isHoldings && statement.status === 'imported') {
      // In-app only: the transactions mail would count the wrong thing.
      const count = statement.importedCount ?? 0
      const asOf = statement.periodEnd === null ? 'its date' : dayText(statement.periodEnd)
      await addNotificationJob(
        {
          userId,
          type: 'finance_statement_imported',
          title: 'Holdings imported',
          body: `${account.name}, as of ${asOf}: ${String(count)} ${count === 1 ? 'holding' : 'holdings'} imported.`,
          metadata: { ...metadata, templateKey: 'finance_statement_imported' },
          dedupeKey,
        },
        { jobId: dedupeKey }
      )
      return
    }
    if (statement.status === 'imported') {
      const count = String(statement.importedCount ?? 0)
      const period =
        statement.periodStart !== null && statement.periodEnd !== null
          ? periodText(statement.periodStart, statement.periodEnd)
          : 'its period'
      await addNotificationJob(
        {
          userId,
          type: 'finance_statement_imported',
          title: 'Statement imported',
          body: `${account.name}, ${period}: ${count} new transactions.`,
          metadata: { ...metadata, templateKey: 'finance_statement_imported' },
          email: {
            to: user.email.toLowerCase(),
            templateKey: 'finance_statement_imported',
            variables: {
              firstName,
              accountName: account.name,
              periodText: period,
              importedCount: count,
              appName,
            },
          },
          dedupeKey,
        },
        { jobId: dedupeKey }
      )
      return
    }
    let reviewMessage = STATEMENT_REVIEW_EMAIL_MESSAGE
    if (isHoldings) reviewMessage = HOLDINGS_REVIEW_EMAIL_MESSAGE
    const detail =
      statement.status === 'needs_review'
        ? reviewMessage
        : (statement.statusDetail ?? STATEMENT_FAILED_MESSAGES.rejected)
    await addNotificationJob(
      {
        userId,
        type: 'finance_statement_needs_attention',
        title: ATTENTION_TITLES[statement.status] ?? 'Statement needs attention',
        body: `${account.name}: ${detail}`,
        metadata: { ...metadata, templateKey: 'finance_statement_needs_attention' },
        email: {
          to: user.email.toLowerCase(),
          templateKey: 'finance_statement_needs_attention',
          variables: { firstName, accountName: account.name, detail, appName },
        },
        dedupeKey,
      },
      { jobId: dedupeKey }
    )
  } catch (error) {
    logger.error('The statement import notice could not be queued', {
      error,
      statementId: statement.id,
    })
  }
}
