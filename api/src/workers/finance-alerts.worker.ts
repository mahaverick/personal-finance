/**
 * @file The Worker for the "finance-alerts" queue: runs the daily card-bill,
 * budget, forecast, statement-overdue and unusual-transaction alert run that
 * finance-alerts.job.ts schedules, one job at a time, since two runs at once
 * would race for the same dedupe keys. Unusual transactions are judged here
 * only.
 */
import { UnrecoverableError, Worker, type Job } from 'bullmq'
import { FINANCE_CARD_ALERTS_JOB } from '@/jobs/finance-alerts.job'
import {
  isTerminalFailure,
  recordPermanentFailure,
  reportFinalJobFailure,
} from '@/jobs/job-failure.job'
import { runBudgetAlerts } from '@/services/finance/budget-alert.service'
import { runCardAlerts } from '@/services/finance/card-alert.service'
import { runForecastAlerts } from '@/services/finance/forecast-alert.service'
import { runStatementOverdueAlerts } from '@/services/finance/statement-overdue-alert.service'
import { runUnusualTransactionAlerts } from '@/services/finance/unusual-transaction-alert.service'
import { logger } from '@/services/logger.service'
import { getQueueConnection } from '@/services/queue.service'
import { redisKey } from '@/services/redis.service'

/**
 * Process one finance-alerts job.
 * @param job - The job; only its name is read.
 * @returns Resolves once every household has been evaluated.
 * @throws {Error} When a card, budget, forecast, overdue or unusual-transaction household could not be evaluated or its notices queued, so BullMQ retries.
 * @throws {UnrecoverableError} For a job name this worker has no handler for.
 */
async function processFinanceAlertsJob(job: Job): Promise<void> {
  if (job.name !== FINANCE_CARD_ALERTS_JOB) {
    throw new UnrecoverableError(`Unknown finance alerts job ${job.name}`)
  }
  const now = new Date()
  const failures: unknown[] = []
  try {
    const run = await runCardAlerts(now)
    logger.info('Card alerts evaluated', { households: run.households })
  } catch (error) {
    failures.push(error)
  }
  try {
    const run = await runBudgetAlerts(now)
    logger.info('Budget alerts evaluated', { households: run.households })
  } catch (error) {
    failures.push(error)
  }
  try {
    const run = await runForecastAlerts(now)
    logger.info('Forecast alerts evaluated', { households: run.households })
  } catch (error) {
    failures.push(error)
  }
  try {
    const run = await runStatementOverdueAlerts(now)
    logger.info('Statement overdue alerts evaluated', { households: run.households })
  } catch (error) {
    failures.push(error)
  }
  try {
    const run = await runUnusualTransactionAlerts(now)
    logger.info('Unusual transaction alerts evaluated', { households: run.households })
  } catch (error) {
    failures.push(error)
  }
  for (const error of failures) logger.error('A finance alerts run failed', { error })
  if (failures.length > 0) throw failures[0]
}

/**
 * Start the Worker for the finance-alerts queue, one run at a time. The
 * 'failed' handler never rejects: a retryable failure logs a warning, and
 * the last attempt calls `recordPermanentFailure`.
 * @returns The running Worker instance (for graceful shutdown).
 */
export function startFinanceAlertsWorker(): Worker {
  const worker = new Worker('finance-alerts', processFinanceAlertsJob, {
    connection: getQueueConnection(),
    prefix: redisKey('bull'),
    concurrency: 1,
    lockDuration: 60_000,
  })

  worker.on('completed', (job) => {
    logger.info('Finance alerts job completed', { jobId: job.id, name: job.name })
  })

  worker.on('failed', (job, error) => {
    const errorId = reportFinalJobFailure('finance-alerts', job, error)
    if (job === undefined || !isTerminalFailure(job, error)) {
      logger.warn('Finance alerts job failed', {
        jobId: job?.id,
        name: job?.name,
        attempt: job?.attemptsMade,
        error,
      })
      return
    }
    void recordPermanentFailure('finance-alerts', job, error, errorId)
  })

  worker.on('error', (error: unknown) => {
    logger.error('Finance alerts worker error', { error })
  })

  return worker
}
