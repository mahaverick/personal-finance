/**
 * @file The Worker for the "statement-import" queue: reads one uploaded
 * statement per job (`importStatement`). A parser or storage outage throws,
 * so BullMQ retries with its backoff; only the job's last failure marks the
 * statement `failed` and tells the uploader, since a retry may still read it.
 * A job for a statement that was deleted finishes quietly.
 */
import { UnrecoverableError, Worker, type Job } from 'bullmq'
import {
  isTerminalFailure,
  recordPermanentFailure,
  reportFinalJobFailure,
} from '@/jobs/job-failure.job'
import { STATEMENT_IMPORT_JOB, type StatementImportJobData } from '@/jobs/statement-import.job'
import {
  importStatement,
  markImportFailed,
  StatementImportRetryableError,
} from '@/services/finance/statement-import.service'
import { logger } from '@/services/logger.service'
import { getQueueConnection } from '@/services/queue.service'
import { redisKey } from '@/services/redis.service'

/**
 * How many statements one replica reads at once. Each holds a decrypted PDF
 * in memory and a parser slot for up to 90 seconds.
 */
const STATEMENT_IMPORT_CONCURRENCY = 2

/**
 * How long a job's lock lasts before BullMQ counts the job as stalled; it is
 * renewed while the job runs, and outlasts the parser's 90-second limit.
 */
const STATEMENT_IMPORT_LOCK_MS = 120_000

/**
 * Process one statement-import job.
 * @param job - The job; its data holds the household and statement ids only.
 * @returns Resolves once the statement is imported or set to a status that needs a person.
 * @throws {Error} When the parser, storage or database is unavailable, so BullMQ retries.
 * @throws {UnrecoverableError} For a job name this worker has no handler for, or a statement the parser refused.
 */
async function processStatementImportJob(job: Job<StatementImportJobData>): Promise<void> {
  if (job.name !== STATEMENT_IMPORT_JOB) {
    throw new UnrecoverableError(`Unknown statement import job ${job.name}`)
  }
  try {
    await importStatement(job.data.tenantId, job.data.statementId, {
      runId: job.id ?? job.data.statementId,
    })
  } catch (error) {
    if (error instanceof UnrecoverableError || error instanceof StatementImportRetryableError) {
      throw error
    }
    // BullMQ keeps a failed job's message and stack for a week; a query error's text holds the bound values.
    throw new StatementImportRetryableError('The statement import failed; see the cause.', {
      cause: error,
    })
  }
}

/**
 * Start the Worker for the statement-import queue. The 'failed' handler never
 * rejects: a retryable failure logs a warning, and the last attempt marks the
 * statement `failed` (unless it finished meanwhile) and calls `recordPermanentFailure`.
 * @returns The running Worker instance (for graceful shutdown).
 */
export function startStatementImportWorker(): Worker {
  const worker = new Worker<StatementImportJobData>('statement-import', processStatementImportJob, {
    connection: getQueueConnection(),
    prefix: redisKey('bull'),
    concurrency: STATEMENT_IMPORT_CONCURRENCY,
    lockDuration: STATEMENT_IMPORT_LOCK_MS,
  })

  worker.on('completed', (job) => {
    logger.info('Statement import job completed', { jobId: job.id, name: job.name })
  })

  worker.on('failed', (job, error) => {
    const errorId = reportFinalJobFailure('statement-import', job, error)
    if (job === undefined || !isTerminalFailure(job, error)) {
      logger.warn('Statement import job failed', {
        jobId: job?.id,
        name: job?.name,
        attempt: job?.attemptsMade,
        error,
      })
      return
    }
    void (async () => {
      if (job.name === STATEMENT_IMPORT_JOB) {
        const reason =
          error instanceof UnrecoverableError || error.name === 'UnrecoverableError'
            ? 'rejected'
            : 'exhausted'
        await markImportFailed(
          job.data.tenantId,
          job.data.statementId,
          reason,
          job.id ?? job.data.statementId
        )
      }
      await recordPermanentFailure('statement-import', job, error, errorId)
    })()
  })

  worker.on('error', (error: unknown) => {
    logger.error('Statement import worker error', { error })
  })

  return worker
}
