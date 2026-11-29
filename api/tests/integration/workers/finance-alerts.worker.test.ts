/**
 * @file A real finance-alerts Worker picks a card-alerts job off the real
 * Redis and runs it with the real clock, and fails an unknown job name for
 * good on its first attempt through `recordPermanentFailure`. The run's
 * alerts are asserted in
 * tests/integration/services/finance/card-alert.service.test.ts with a fixed
 * clock; here it is asserted only as a job that completes.
 */
import { afterAll, describe, expect, it, vi } from 'vite-plus/test'
import { FINANCE_CARD_ALERTS_JOB } from '@/jobs/finance-alerts.job'
import { logger } from '@/services/logger.service'
import {
  addJob,
  closeQueue,
  getFinanceAlertsQueue,
  getNotificationQueue,
} from '@/services/queue.service'
import { startFinanceAlertsWorker } from '@/workers/finance-alerts.worker'
import { waitForJobSettled, waitForLoggedCall } from '../../helpers/queue-jobs'

describe('finance-alerts.worker', () => {
  const worker = startFinanceAlertsWorker()

  afterAll(async () => {
    await worker.close()
    await getFinanceAlertsQueue().obliterate({ force: true })
    await getNotificationQueue().obliterate({ force: true })
    await closeQueue()
  })

  it('runs a queued card-alerts job to completion', async () => {
    const job = await addJob(getFinanceAlertsQueue(), FINANCE_CARD_ALERTS_JOB, {}, { attempts: 1 })
    if (!job.id) throw new Error('expected addJob to assign a job id')
    await expect(waitForJobSettled(worker, getFinanceAlertsQueue(), job.id)).resolves.toBe(
      'completed'
    )
  })

  it('logs an unknown job name as a permanent failure on its first attempt', async () => {
    const loggerError = vi.spyOn(logger, 'error')

    try {
      const job = await addJob(getFinanceAlertsQueue(), 'no-such-job', {}, { attempts: 3 })
      if (!job.id) throw new Error('expected addJob to assign a job id')
      const jobId = job.id

      await waitForLoggedCall(
        loggerError,
        (message, meta) => message === 'job failed permanently' && meta?.jobId === jobId,
        10_000
      )
      expect(loggerError).toHaveBeenCalledWith(
        'job failed permanently',
        expect.objectContaining({
          queue: 'finance-alerts',
          jobId,
          name: 'no-such-job',
          attemptsMade: 1,
        })
      )
    } finally {
      loggerError.mockRestore()
    }
  })
})
