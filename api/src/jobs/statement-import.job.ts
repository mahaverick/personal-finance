/**
 * @file The one place a statement import job's payload shape and default
 * options are defined. Uploads and retries produce the job; the import worker
 * consumes it.
 */
import type { Job, JobsOptions } from 'bullmq'
import { JobPriority } from '@/constants/queue.constants'
import { addJob, getStatementImportQueue } from '@/services/queue.service'

/**
 * The import job's name.
 */
export const STATEMENT_IMPORT_JOB = 'import-statement'

/**
 * The payload of an import job: ids only, never the PDF, its text or a password.
 */
export interface StatementImportJobData {
  tenantId: string
  statementId: string
}

/**
 * Options for every import job. A run that throws is retried with a growing
 * delay; a failed job stays a week for inspection. A completed job is removed,
 * so the upload's job id (the statement id) is free again.
 */
export const statementImportJobDefaults: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  priority: JobPriority.normal,
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 3600 },
}

/**
 * Queue a statement for import. An upload passes `{ jobId: statementId }`, so
 * the same statement is never queued twice at once; a retry passes a fresh id,
 * since a failed job from the first run is kept and would swallow the same one.
 * @param data - The statement to import.
 * @param options - Job options on top of the defaults.
 * @returns The queued job.
 */
export async function addStatementImportJob(
  data: StatementImportJobData,
  options?: JobsOptions
): Promise<Job<StatementImportJobData>> {
  return addJob(getStatementImportQueue(), STATEMENT_IMPORT_JOB, data, {
    ...statementImportJobDefaults,
    ...options,
  })
}
