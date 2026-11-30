/**
 * @file A household's statement PDFs: upload, list, read, retry and delete.
 * An upload stores the bytes encrypted under
 * `tenants/{tenantId}/statements/{statementId}.pdf`, inserts the `queued` row
 * and then queues the import job for the import worker. Every write
 * re-reads the actor's role under lock and records its audit entry; no audit
 * entry, log or job carries the PDF's bytes, text or password.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  HOLDINGS_ACCOUNT_TAKES_XLSX_MESSAGE,
  HOLDINGS_FORMATS,
  STATEMENT_ACCOUNT_TAKES_PDF_MESSAGE,
  STATEMENT_FILE_TYPE_MISMATCH_CODE,
  STATEMENT_NOT_RETRYABLE_CODE,
  STATEMENT_NOT_RETRYABLE_MESSAGE,
  STATEMENT_QUEUE_FAILED_DETAIL,
  STATEMENT_RETRYABLE_STATUSES,
  STATEMENT_STUCK_AFTER_MS,
  type StatementFileType,
  type StatementRetryFromStatus,
} from '@/constants/finance.constants'
import type { FinanceStatement } from '@/database/models/finance-statement.model'
import { HttpError } from '@/errors/http-error'
import { notFoundError } from '@/errors/not-found-errors'
import { addStatementImportJob } from '@/jobs/statement-import.job'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import { FinanceHoldingRepository } from '@/repositories/finance-holding.repository'
import { FinanceStatementRepository } from '@/repositories/finance-statement.repository'
import { record } from '@/services/audit.service'
import { withTransaction } from '@/services/database.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import { reconcileQuietly } from '@/services/finance/finance-reconcile.service'
import { detachStatement } from '@/services/finance/statement-import.service'
import { logger } from '@/services/logger.service'
import { deleteObject, putObject } from '@/services/object-storage.service'
import type { Actor } from '@/types/actor'
import type { ListPage } from '@/utilities/list-page.utilities'
import type { StatementListQuery } from '@/validators/finance.validators'

const accountRepository = new FinanceAccountRepository()
const statementRepository = new FinanceStatementRepository()
const holdingRepository = new FinanceHoldingRepository()

/**
 * The object key of a statement's file.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @param fileType - The file's kind, which is its extension.
 * @returns The key.
 */
function objectKey(tenantId: string, statementId: string, fileType: StatementFileType): string {
  return `tenants/${tenantId}/statements/${statementId}.${fileType}`
}

/**
 * Queue a statement's import. When the queue refuses, the statement is marked
 * `failed` with a plain detail, so the person can retry it, and the error is
 * rethrown for the caller's answer.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @param jobId - The job's id: the statement id for an upload, a fresh one for a retry.
 */
async function enqueueImport(tenantId: string, statementId: string, jobId: string): Promise<void> {
  try {
    await addStatementImportJob({ tenantId, statementId }, { jobId })
  } catch (error) {
    await statementRepository.setStatus(tenantId, statementId, {
      status: 'failed',
      statusDetail: STATEMENT_QUEUE_FAILED_DETAIL,
    })
    throw error
  }
}

/**
 * Store an uploaded PDF or XLSX holdings export and queue its import. The same bytes for the same
 * account are never stored twice: the existing statement comes back with
 * `duplicate: true` and nothing is queued.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param accountId - The account the statement belongs to.
 * @param bytes - The file, already checked for its `%PDF-` or zip start.
 * @param fileType - Which of the two it is.
 * @returns The statement, and whether it already existed.
 * @throws {HttpError} 404 when the actor is not a member or the household has no such live account; 403 below editor; 400 `STATEMENT_FILE_TYPE_MISMATCH` when an XLSX goes to an account that is not a holdings account, or a PDF to one that is.
 */
export async function uploadStatement(
  actor: Actor,
  tenantId: string,
  accountId: string,
  bytes: Buffer,
  fileType: StatementFileType
): Promise<{ statement: FinanceStatement; duplicate: boolean }> {
  const fileSha256 = createHash('sha256').update(bytes).digest('hex')
  let storedKey: string | undefined
  let result: { statement: FinanceStatement; duplicate: boolean }
  try {
    result = await withTransaction(async (tx) => {
      await lockWriter(actor, tenantId, tx)
      // The account row lock serialises uploads to one account, so the duplicate check cannot race.
      const account = await accountRepository.lockLive(tenantId, accountId, tx)
      if (!account) throw notFoundError('financeAccount')
      const holdings = HOLDINGS_FORMATS.some((format) => format === account.statementFormat)
      if (holdings !== (fileType === 'xlsx')) {
        throw new HttpError(
          holdings ? HOLDINGS_ACCOUNT_TAKES_XLSX_MESSAGE : STATEMENT_ACCOUNT_TAKES_PDF_MESSAGE,
          400,
          STATEMENT_FILE_TYPE_MISMATCH_CODE
        )
      }
      const existing = await statementRepository.findBySha(tenantId, accountId, fileSha256, tx)
      if (existing) return { statement: existing, duplicate: true }
      const statementId = await statementRepository.newId(tx)
      const fileKey = objectKey(tenantId, statementId, fileType)
      // Set before the put: a timeout can fire after storage kept the object but before the answer arrives.
      storedKey = fileKey
      await putObject(fileKey, bytes)
      const statement = await statementRepository.insert(
        {
          id: statementId,
          tenantId,
          accountId,
          uploadedByUserId: actor.userId,
          fileKey,
          fileSha256,
          byteSize: bytes.length,
          status: 'queued',
        },
        tx
      )
      await record(
        {
          action: 'finance.statement_uploaded',
          actor,
          access: 'member',
          tenantId,
          targetId: statementId,
          metadata: { accountId, byteSize: bytes.length },
        },
        tx
      )
      return { statement, duplicate: false }
    })
  } catch (error) {
    // The row never committed: take the encrypted object back out so nothing is orphaned.
    if (storedKey !== undefined) await removeObjectQuietly(storedKey)
    throw error
  }
  if (!result.duplicate) await enqueueImport(tenantId, result.statement.id, result.statement.id)
  return result
}

/**
 * Delete an object, logging instead of failing: the row is the source of truth.
 * @param key - The object key.
 */
async function removeObjectQuietly(key: string): Promise<void> {
  try {
    await deleteObject(key)
  } catch (error) {
    logger.warn('A statement object could not be deleted; it stays encrypted in storage', {
      error,
    })
  }
}

/**
 * One page of the household's statements.
 * @param tenantId - The household.
 * @param query - The parsed list query.
 * @returns The page.
 * @throws {InvalidCursorError} When the cursor does not verify.
 */
export async function listStatements(
  tenantId: string,
  query: StatementListQuery
): Promise<ListPage<FinanceStatement>> {
  return statementRepository.list(tenantId, query.params, {
    accountId: query.filters.accountId,
    statuses: query.filters.status,
  })
}

/**
 * Which holdings uploads among these statements were replaced by a later
 * upload for the same account and date.
 * @param tenantId - The household.
 * @param statements - The statements being shown.
 * @returns The ids of the superseded ones.
 */
export async function supersededStatementIds(
  tenantId: string,
  statements: FinanceStatement[]
): Promise<Set<string>> {
  return holdingRepository.supersededStatementIds(
    tenantId,
    statements.map((row) => row.id)
  )
}

/**
 * One of the household's statements.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @returns The statement.
 * @throws {HttpError} 404 when the household has no such statement.
 */
export async function getStatement(
  tenantId: string,
  statementId: string
): Promise<FinanceStatement> {
  const statement = await statementRepository.findById(tenantId, statementId)
  if (!statement) throw notFoundError('financeStatement')
  return statement
}

/**
 * The status a retry starts from: a status that waits on the person, or a
 * `parsing` that has not changed for `STATEMENT_STUCK_AFTER_MS`, since its job died.
 * @param statement - The locked statement.
 * @returns The status, or undefined when a retry is not allowed now.
 */
function retryFrom(statement: FinanceStatement): StatementRetryFromStatus | undefined {
  if (statement.status === 'parsing') {
    return Date.now() - statement.updatedAt.getTime() >= STATEMENT_STUCK_AFTER_MS
      ? 'parsing'
      : undefined
  }
  return STATEMENT_RETRYABLE_STATUSES.find((status) => status === statement.status)
}

/**
 * Queue a statement again, from a state that waits on the person, or from a
 * `parsing` its job left behind.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @returns The statement, `queued` again.
 * @throws {HttpError} 404 when the actor is not a member or the household has no such statement; 403 below editor; 409 `STATEMENT_NOT_RETRYABLE` unless it is `password_needed`, `failed` or `unsupported`, or `parsing` for 15 minutes.
 */
export async function retryStatement(
  actor: Actor,
  tenantId: string,
  statementId: string
): Promise<FinanceStatement> {
  const statement = await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await statementRepository.lockById(tenantId, statementId, tx)
    if (!current) throw notFoundError('financeStatement')
    const from = retryFrom(current)
    if (from === undefined) {
      throw new HttpError(STATEMENT_NOT_RETRYABLE_MESSAGE, 409, STATEMENT_NOT_RETRYABLE_CODE)
    }
    const updated = await statementRepository.setStatus(
      tenantId,
      statementId,
      { status: 'queued', statusDetail: null },
      tx
    )
    if (!updated) throw notFoundError('financeStatement')
    await record(
      {
        action: 'finance.statement_retried',
        actor,
        access: 'member',
        tenantId,
        targetId: statementId,
        metadata: { from: from satisfies StatementRetryFromStatus },
      },
      tx
    )
    return updated
  })
  // A fresh id: a failed run's job is kept for a week and would swallow the statement id.
  await enqueueImport(tenantId, statementId, `${statementId}-${randomUUID()}`)
  return statement
}

/**
 * Delete a statement row and then its stored PDF. Its lines that another
 * stored statement of the account covers move to that statement first
 * (`detachStatement`); the rest go with it, and the chain checks other
 * statements held against it are dropped. A PDF that cannot be deleted is
 * logged and stays encrypted in storage.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @throws {HttpError} 404 when the actor is not a member or the household has no such statement; 403 below editor.
 */
export async function deleteStatement(
  actor: Actor,
  tenantId: string,
  statementId: string
): Promise<void> {
  const fileKey = await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const found = await statementRepository.findById(tenantId, statementId, tx)
    if (!found) throw notFoundError('financeStatement')
    // The import's order: the account row, then the statement, so a delete never races an import.
    await accountRepository.lockIncludingDeleted(tenantId, found.accountId, tx)
    const current = await statementRepository.lockById(tenantId, statementId, tx)
    if (!current) throw notFoundError('financeStatement')
    await detachStatement(tx, current)
    // Read before the delete: the cascade removes the snapshot with its statement.
    const snapshot = await holdingRepository.findByStatement(tenantId, statementId, tx)
    await statementRepository.delete(tenantId, statementId, tx)
    // Under the account lock taken above (setCurrent has no lock of its own): the next latest upload of the date takes over, and the date disappears when none is left.
    if (snapshot?.isCurrent)
      await holdingRepository.setCurrent(snapshot.accountId, snapshot.asOf, tx)
    await record(
      {
        action: 'finance.statement_deleted',
        actor,
        access: 'member',
        tenantId,
        targetId: statementId,
        metadata: {},
      },
      tx
    )
    return current.fileKey
  })
  await removeObjectQuietly(fileKey)
  await reconcileQuietly(tenantId, undefined, { useAi: false })
}
