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
import * as budgetAlerts from '@/services/finance/budget-alert.service'
import * as cardAlerts from '@/services/finance/card-alert.service'
import * as forecastAlerts from '@/services/finance/forecast-alert.service'
import * as overdueAlerts from '@/services/finance/statement-overdue-alert.service'
import * as unusualAlerts from '@/services/finance/unusual-transaction-alert.service'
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

  it('logs every failed run before the job fails', async () => {
    const loggerError = vi.spyOn(logger, 'error')
    vi.spyOn(cardAlerts, 'runCardAlerts').mockRejectedValueOnce(new Error('card run down'))
    vi.spyOn(budgetAlerts, 'runBudgetAlerts').mockRejectedValueOnce(new Error('budget run down'))
    vi.spyOn(forecastAlerts, 'runForecastAlerts').mockRejectedValueOnce(
      new Error('forecast run down')
    )
    vi.spyOn(overdueAlerts, 'runStatementOverdueAlerts').mockRejectedValueOnce(
      new Error('overdue run down')
    )
    vi.spyOn(unusualAlerts, 'runUnusualTransactionAlerts').mockRejectedValueOnce(
      new Error('unusual run down')
    )
    try {
      const job = await addJob(
        getFinanceAlertsQueue(),
        FINANCE_CARD_ALERTS_JOB,
        {},
        { attempts: 1 }
      )
      if (!job.id) throw new Error('expected addJob to assign a job id')
      await expect(waitForJobSettled(worker, getFinanceAlertsQueue(), job.id)).resolves.toBe(
        'failed'
      )
      const messages = loggerError.mock.calls
        .filter(([message]) => message === 'A finance alerts run failed')
        .map(([, meta]) => (meta as { error: Error }).error.message)
      expect(messages).toEqual([
        'card run down',
        'budget run down',
        'forecast run down',
        'overdue run down',
        'unusual run down',
      ])
    } finally {
      vi.restoreAllMocks()
    }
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
