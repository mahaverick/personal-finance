/**
 * @file The finance-alerts queue's schedule: the card-bill alert run, daily
 * at 08:00 in Asia/Kolkata, which decides every household's due, balance and
 * part-payment alerts and sends any alert a run before could not. The
 * scheduler lives in Redis under `REDIS_KEY_PREFIX`, so every replica that
 * upserts it shares one schedule.
 */
import type { JobSchedulerTemplateOptions } from 'bullmq'
import { FINANCE_ALERT_TIME_ZONE } from '@/constants/finance.constants'
import { getFinanceAlertsQueue } from '@/services/queue.service'

/**
 * The daily run's job name, and the id of the scheduler that creates it.
 */
export const FINANCE_CARD_ALERTS_JOB = 'card-alerts'

/**
 * Options for every run. A run in which a household could not be read or
 * its notices queued throws, and the retries run it again: each alert's
 * dedupe key makes a rerun send only what is still unsent.
 */
const financeAlertsJobDefaults: JobSchedulerTemplateOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 3600 },
}

/**
 * Register the daily card-bill alert run. Idempotent: every call upserts the same scheduler id.
 * @returns Resolves once the scheduler and its next job are stored in Redis.
 */
export async function ensureFinanceAlertsSchedule(): Promise<void> {
  await getFinanceAlertsQueue().upsertJobScheduler(
    FINANCE_CARD_ALERTS_JOB,
    { pattern: '0 8 * * *', tz: FINANCE_ALERT_TIME_ZONE },
    { name: FINANCE_CARD_ALERTS_JOB, opts: financeAlertsJobDefaults }
  )
}
