/**
 * @file A real statement-import Worker on the real Redis, with the parser
 * stubbed: a job for a deleted statement completes quietly, an unknown job
 * name fails for good on its first attempt, and a parser outage on the last
 * attempt marks the statement `failed` and tells its uploader once.
 */
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { STATEMENT_FAILED_MESSAGES } from '@/constants/finance.constants'
import type { NotificationJobData } from '@/jobs/notification.job'
import { STATEMENT_IMPORT_JOB } from '@/jobs/statement-import.job'
import { FinanceStatementRepository } from '@/repositories/finance-statement.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import * as parserClient from '@/services/finance/parser-client.service'
import { logger } from '@/services/logger.service'
import { deleteObject, putObject } from '@/services/object-storage.service'
import {
  addJob,
  closeQueue,
  getNotificationQueue,
  getStatementImportQueue,
} from '@/services/queue.service'
import { startStatementImportWorker } from '@/workers/statement-import.worker'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { queuedJobs, waitForJobSettled, waitForLoggedCall } from '../../helpers/queue-jobs'
import { waitUntil } from '../../helpers/timing'

const statementRepository = new FinanceStatementRepository()
const tenantIds: string[] = []
const storedKeys: string[] = []

/**
 * A household with one savings account and one queued statement whose PDF is in storage.
 * @returns The uploader, household and statement ids.
 */
async function queuedStatement(): Promise<{
  ownerId: string
  tenantId: string
  statementId: string
}> {
  const owner = await createTrackedUser({ firstName: 'Asha' })
  const tenant = await new TenantRepository().create({
    name: 'Worker Home',
    slug: `worker-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, statement_format, name, number_mask)
    values (${tenant.id}, 'hdfc', 'savings', 'hdfc_savings', 'Joint Savings', '1234')
    returning id`
  if (!account) throw new Error('expected an account row')
  const statementId = randomUUID()
  const fileKey = `tenants/${tenant.id}/statements/${statementId}.pdf`
  await putObject(fileKey, Buffer.from('%PDF-1.7 synthetic worker'))
  storedKeys.push(fileKey)
  await statementRepository.insert({
    id: statementId,
    tenantId: tenant.id,
    accountId: account.id,
    uploadedByUserId: owner.id,
    fileKey,
    fileSha256: createHash('sha256').update(statementId).digest('hex'),
    byteSize: 25,
    status: 'queued',
  })
  return { ownerId: owner.id, tenantId: tenant.id, statementId }
}

/**
 * How many lines a statement stored.
 * @param statementId - The statement.
 * @returns The count.
 */
async function linesCount(statementId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from finance_transactions where statement_id = ${statementId}`
  return row?.count ?? -1
}

describe('statement-import.worker', () => {
  const worker = startStatementImportWorker()

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(storedKeys.splice(0).map((key) => deleteObject(key)))
    await truncateAuditLogs()
    if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
    tenantIds.length = 0
    await deleteTrackedUsers()
  })

  afterAll(async () => {
    await worker.close()
    await getStatementImportQueue().obliterate({ force: true })
    await getNotificationQueue().obliterate({ force: true })
    await closeQueue()
  })

  it('completes a job whose statement was deleted', async () => {
    const parse = vi.spyOn(parserClient, 'parseStatement')
    const job = await addJob(
      getStatementImportQueue(),
      STATEMENT_IMPORT_JOB,
      { tenantId: randomUUID(), statementId: randomUUID() },
      { attempts: 1 }
    )
    if (!job.id) throw new Error('expected addJob to assign a job id')

    await expect(waitForJobSettled(worker, getStatementImportQueue(), job.id)).resolves.toBe(
      'completed'
    )
    expect(parse).not.toHaveBeenCalled()
  })

  it('logs an unknown job name as a permanent failure on its first attempt', async () => {
    const loggerError = vi.spyOn(logger, 'error')
    const job = await addJob(getStatementImportQueue(), 'no-such-job', {}, { attempts: 3 })
    if (!job.id) throw new Error('expected addJob to assign a job id')
    const jobId = job.id

    await waitForLoggedCall(
      loggerError,
      (message, meta) => message === 'job failed permanently' && meta?.jobId === jobId,
      10_000
    )
    expect(loggerError).toHaveBeenCalledWith(
      'job failed permanently',
      expect.objectContaining({ queue: 'statement-import', jobId, attemptsMade: 1 })
    )
  })

  it('marks the statement failed and tells the uploader after the last attempt fails', async () => {
    const { ownerId, tenantId, statementId } = await queuedStatement()
    vi.spyOn(parserClient, 'parseStatement').mockResolvedValue({
      kind: 'unavailable',
      reason: 'status 500',
    })

    const job = await addJob(
      getStatementImportQueue(),
      STATEMENT_IMPORT_JOB,
      { tenantId, statementId },
      { attempts: 1 }
    )
    if (!job.id) throw new Error('expected addJob to assign a job id')
    await expect(waitForJobSettled(worker, getStatementImportQueue(), job.id)).resolves.toBe(
      'failed'
    )

    const failed = await waitUntil(
      async () => {
        const row = await statementRepository.findById(tenantId, statementId)
        return row?.status === 'failed' ? row : undefined
      },
      { message: 'the statement to be marked failed' }
    )
    expect(failed.statusDetail).toBe(STATEMENT_FAILED_MESSAGES.exhausted)
    const notices = await waitUntil(
      async () => {
        const jobs = await queuedJobs<NotificationJobData>(getNotificationQueue())
        const mine = jobs.filter((each) => each.data.userId === ownerId)
        return mine.length > 0 ? mine : undefined
      },
      { message: 'the uploader notice' }
    )
    expect(notices.map((each) => each.data.type)).toEqual(['finance_statement_needs_attention'])
  })

  it('keeps the bound values of a failed query out of the stored job failure', async () => {
    const { tenantId, statementId } = await queuedStatement()
    vi.spyOn(parserClient, 'parseStatement').mockResolvedValue({
      kind: 'parsed',
      result: {
        kind: 'statement',
        format: 'hdfc_savings',
        account_mask: '1234',
        period: { start: '2026-01-01', end: '2026-01-31' },
        summary: { opening_minor: 0, closing_minor: 987_654 },
        transactions: [
          {
            date: '2026-01-02',
            time: null,
            // Postgres refuses a NUL in text, so the insert fails with its parameters in the error.
            description: 'SECRET SHOP\u0000',
            amount_minor: 987_654,
            direction: 'credit',
            reference: null,
            balance_minor: 987_654,
            cardholder: null,
            is_international: false,
            line_no: 1,
          },
        ],
        reconciliation: { ok: true, checks: [] },
      },
    })

    const job = await addJob(
      getStatementImportQueue(),
      STATEMENT_IMPORT_JOB,
      { tenantId, statementId },
      { attempts: 1 }
    )
    if (!job.id) throw new Error('expected addJob to assign a job id')
    await expect(waitForJobSettled(worker, getStatementImportQueue(), job.id)).resolves.toBe(
      'failed'
    )

    const stored = await getStatementImportQueue().getJob(job.id)
    const kept = [stored?.failedReason ?? '', ...(stored?.stacktrace ?? [])].join('\n')
    expect(stored?.failedReason).toBe('The statement import failed; see the cause.')
    expect(kept).not.toContain('SECRET')
    expect(kept).not.toContain('987654')
    expect(await linesCount(statementId)).toBe(0)
  })
})
