/**
 * @file Exercises the card-bill alert schedule against the real Redis, under
 * this worker's own `REDIS_KEY_PREFIX`. No Worker runs in this file, so the
 * scheduled job stays queued until `afterAll` removes it.
 */
import { afterAll, describe, expect, it } from 'vite-plus/test'
import { ensureFinanceAlertsSchedule, FINANCE_CARD_ALERTS_JOB } from '@/jobs/finance-alerts.job'
import { closeQueue, getFinanceAlertsQueue } from '@/services/queue.service'

describe('ensureFinanceAlertsSchedule', () => {
  afterAll(async () => {
    await getFinanceAlertsQueue().obliterate({ force: true })
    await closeQueue()
  })

  it('registers one run daily at 08:00 in Asia/Kolkata, however many times it is called', async () => {
    await ensureFinanceAlertsSchedule()
    await ensureFinanceAlertsSchedule()

    const queue = getFinanceAlertsQueue()
    expect(await queue.getJobSchedulersCount()).toBe(1)
    const scheduler = await queue.getJobScheduler(FINANCE_CARD_ALERTS_JOB)
    expect(scheduler).toMatchObject({
      name: FINANCE_CARD_ALERTS_JOB,
      pattern: '0 8 * * *',
      tz: 'Asia/Kolkata',
    })
    expect(scheduler?.template?.opts).toMatchObject({ attempts: 3, removeOnComplete: true })
  })
})
