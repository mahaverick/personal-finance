/**
 * @file Recurring detection: suggests expected items (rent, a salary, an EMI,
 * a yearly premium) from the last year of a household's savings account
 * lines. Lines are grouped by account, direction and normalised merchant. A
 * group is monthly when its latest run of lines is 25 to 35 days apart with
 * amounts within 15% of the median (at least three lines in the last 120
 * days or four in the year), and yearly when its last two lines are 350 to
 * 380 days apart within 25%. A group already covered by any non-deleted item
 * of the same account, direction and merchant, dismissed ones included, is
 * left alone, so a dismissal is permanent. Card payments, interest, fees and
 * refunds never count. Lines are read for 400 days so a yearly pair can be
 * 380 days apart; the monthly rules keep their own 120 and 365 day windows.
 * A pattern must still be live: a monthly one ends within 45 days of its
 * account's latest line (statements lag behind today, so recency is measured
 * against the account, not the clock), a yearly one within 400. A suggestion
 * starts the day after its latest line, not today, so the occurrences after
 * the last statement and before today still count. Coverage compares
 * merchants normalised as at import, so a typed "test rent" covers "TEST
 * RENT". The day arithmetic is on calendar days, so the household's time zone
 * only decides "today".
 */
import { sql } from 'drizzle-orm'
import {
  FINANCE_ALERT_TIME_ZONE,
  EXPECTED_ITEM_MERCHANT_MAX_LENGTH,
  EXPECTED_ITEM_NAME_MAX_LENGTH,
  type ExpectedItemDirection,
} from '@/constants/finance.constants'
import { FinanceExpectedItemRepository } from '@/repositories/finance-expected-item.repository'
import { withTransaction, type DbExecutor } from '@/services/database.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import { logger } from '@/services/logger.service'
import type { Actor } from '@/types/actor'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { addDays, type ExpectedItemSchedule } from '@/utilities/finance-schedule.utilities'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'

const itemRepository = new FinanceExpectedItemRepository()

const YEAR_DAYS = 365
const LOOKBACK_DAYS = 400
const MONTHLY_LIVE_DAYS = 45
const YEARLY_LIVE_DAYS = 400
const MONTHLY_RECENT_DAYS = 120
const MONTHLY_MIN_RECENT = 3
const MONTHLY_MIN_IN_YEAR = 4
const MONTHLY_GAP = { min: 25, max: 35 }
const MONTHLY_DRIFT_PERCENT = 15
const YEARLY_GAP = { min: 350, max: 380 }
const YEARLY_DRIFT_PERCENT = 25
const DAY_MS = 86_400_000

/**
 * One line detection reads.
 */
export interface DetectionLine {
  accountId: string
  direction: ExpectedItemDirection
  merchant: string
  postedOn: string
  amountMinor: number
  categoryId: string | null
}

/**
 * A suggested item, before it is stored.
 */
export interface DetectedPattern {
  accountId: string
  direction: ExpectedItemDirection
  merchant: string
  schedule: ExpectedItemSchedule
  amountMinor: number
  /**
   * The day after the latest line seen, so every occurrence not yet in a
   * statement is counted, today or not.
   */
  startsOn: string
  categoryId: string | null
}

/**
 * Whole days from one day to a later one.
 * @param from - `YYYY-MM-DD`.
 * @param to - `YYYY-MM-DD`.
 * @returns The difference.
 */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

/**
 * The median of some amounts; the mean of the middle two, rounded, for an even count.
 * @param values - At least one amount.
 * @returns The median.
 */
function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2)
}

/**
 * Whether every amount is within a percentage of the median.
 * @param values - The amounts.
 * @param percent - The allowed drift.
 * @returns True when all are.
 */
function isWithinDrift(values: number[], percent: number): boolean {
  const middle = median(values)
  return values.every((value) => Math.abs(value - middle) * 100 <= percent * middle)
}

/**
 * The value that occurs most often; of equal counts, the one seen last.
 * @param values - The values in the order seen.
 * @returns The value, or null when there are none.
 */
function mostCommon<T>(values: T[]): T | null {
  const seen = new Map<T, { count: number; last: number }>()
  for (const [index, value] of values.entries()) {
    seen.set(value, { count: (seen.get(value)?.count ?? 0) + 1, last: index })
  }
  let best: T | null = null
  let bestScore: { count: number; last: number } | undefined
  for (const [value, score] of seen) {
    if (
      !bestScore ||
      score.count > bestScore.count ||
      (score.count === bestScore.count && score.last > bestScore.last)
    ) {
      best = value
      bestScore = score
    }
  }
  return best
}

/**
 * The latest run of lines, ending at the last one, each 25 to 35 days after the one before.
 * @param lines - One group's lines, oldest first.
 * @returns The run, oldest first.
 */
function trailingMonthlyRun(lines: DetectionLine[]): DetectionLine[] {
  let start = lines.length - 1
  while (start > 0) {
    const gap = daysBetween(lines[start - 1]!.postedOn, lines[start]!.postedOn)
    if (gap < MONTHLY_GAP.min || gap > MONTHLY_GAP.max) break
    start -= 1
  }
  return lines.slice(start)
}

/**
 * The schedule and amount a group of lines follows, if it follows one.
 * @param lines - One group's lines within the lookback, oldest first.
 * @param today - `YYYY-MM-DD`.
 * @param accountLatest - The day of the account's latest line of any kind.
 * @returns The schedule and amount, or null.
 */
function patternOf(
  lines: DetectionLine[],
  today: string,
  accountLatest: string
): { schedule: ExpectedItemSchedule; amountMinor: number; sample: DetectionLine[] } | null {
  const yearFrom = addDays(today, -YEAR_DAYS)
  const run = trailingMonthlyRun(lines.filter((line) => line.postedOn >= yearFrom))
  const recentFrom = addDays(today, -MONTHLY_RECENT_DAYS)
  const recent = run.filter((line) => line.postedOn >= recentFrom).length
  const amounts = run.map((line) => line.amountMinor)
  const latestRun = run.at(-1)
  if (
    latestRun &&
    daysBetween(latestRun.postedOn, accountLatest) <= MONTHLY_LIVE_DAYS &&
    (recent >= MONTHLY_MIN_RECENT || run.length >= MONTHLY_MIN_IN_YEAR) &&
    isWithinDrift(amounts, MONTHLY_DRIFT_PERCENT)
  ) {
    const day = mostCommon(run.map((line) => Number(line.postedOn.slice(8, 10))))!
    return {
      schedule: { kind: 'monthly', day },
      amountMinor: median(amounts.slice(-3)),
      sample: run,
    }
  }
  const [previous, latest] = lines.slice(-2)
  if (previous && latest) {
    const gap = daysBetween(previous.postedOn, latest.postedOn)
    if (
      daysBetween(latest.postedOn, accountLatest) <= YEARLY_LIVE_DAYS &&
      gap >= YEARLY_GAP.min &&
      gap <= YEARLY_GAP.max &&
      isWithinDrift([previous.amountMinor, latest.amountMinor], YEARLY_DRIFT_PERCENT)
    ) {
      return {
        schedule: {
          kind: 'yearly',
          month: Number(latest.postedOn.slice(5, 7)),
          day: Number(latest.postedOn.slice(8, 10)),
        },
        amountMinor: latest.amountMinor,
        sample: [previous, latest],
      }
    }
  }
  return null
}

/**
 * The recurring patterns in a household's lines. Pure.
 * @param lines - Candidate lines in any order; only the last 400 days up to today count.
 * @param today - `YYYY-MM-DD`.
 * @param latestByAccount - Each account's latest posted day over all its lines, flagged ones too; defaults to the latest candidate line.
 * @returns One suggestion per account, direction and merchant that follows a pattern.
 */
export function detectPatterns(
  lines: DetectionLine[],
  today: string,
  latestByAccount: ReadonlyMap<string, string> = new Map()
): DetectedPattern[] {
  const from = addDays(today, -LOOKBACK_DAYS)
  const groups = new Map<string, DetectionLine[]>()
  const ordered = lines
    .filter((line) => line.postedOn >= from && line.postedOn <= today)
    .toSorted((a, b) => a.postedOn.localeCompare(b.postedOn))
  const accountLatest = new Map<string, string>()
  for (const line of ordered) {
    const key = JSON.stringify([line.accountId, line.direction, line.merchant])
    const group = groups.get(key)
    if (group) group.push(line)
    else groups.set(key, [line])
    accountLatest.set(line.accountId, line.postedOn)
  }
  const patterns: DetectedPattern[] = []
  for (const group of groups.values()) {
    const found = patternOf(
      group,
      today,
      latestByAccount.get(group[0]!.accountId) ?? accountLatest.get(group[0]!.accountId)!
    )
    if (!found) continue
    const latest = group.at(-1)!
    // Not floored at today: the occurrences between the last statement and today are not in any statement yet.
    const startsOn = addDays(latest.postedOn, 1)
    patterns.push({
      accountId: latest.accountId,
      direction: latest.direction,
      merchant: latest.merchant,
      schedule: found.schedule,
      amountMinor: found.amountMinor,
      startsOn,
      categoryId: mostCommon(
        found.sample.flatMap((line) => (line.categoryId ? [line.categoryId] : []))
      ),
    })
  }
  return patterns
}

/**
 * The key an item or a pattern covers, its merchant normalised as at import.
 * @param accountId - The account.
 * @param direction - In or out.
 * @param merchant - The merchant; null for an item that names none.
 * @returns The key.
 */
function coverageKey(accountId: string, direction: string, merchant: string | null): string {
  return JSON.stringify([
    accountId,
    direction,
    merchant === null ? null : normaliseMerchant(merchant),
  ])
}

/**
 * Detect and store suggestions inside a transaction, serialised per household.
 * @param tenantId - The household.
 * @param today - `YYYY-MM-DD`.
 * @param tx - The transaction.
 * @returns How many suggestions were stored.
 */
async function detectIn(tenantId: string, today: string, tx: DbExecutor): Promise<number> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`finance-recurring-detection:${tenantId}`}, 0))`
  )
  const lines = await itemRepository.listDetectionLines(
    tenantId,
    addDays(today, -LOOKBACK_DAYS),
    today,
    tx
  )
  const latestByAccount = await itemRepository.latestPostedByAccount(tenantId, today, tx)
  const coverage = await itemRepository.listCoverage(tenantId, tx)
  const covered = new Set(
    coverage.map((row) => coverageKey(row.accountId, row.direction, row.matchMerchant))
  )
  let suggested = 0
  for (const pattern of detectPatterns(lines, today, latestByAccount)) {
    if (
      pattern.merchant.length > EXPECTED_ITEM_MERCHANT_MAX_LENGTH ||
      covered.has(coverageKey(pattern.accountId, pattern.direction, pattern.merchant))
    ) {
      continue
    }
    await itemRepository.insert(
      {
        tenantId,
        accountId: pattern.accountId,
        name: pattern.merchant.slice(0, EXPECTED_ITEM_NAME_MAX_LENGTH),
        direction: pattern.direction,
        amountMinor: pattern.amountMinor,
        schedule: pattern.schedule,
        startsOn: pattern.startsOn,
        categoryId: pattern.categoryId,
        matchMerchant: pattern.merchant,
        source: 'detected',
        status: 'suggested',
        createdByUserId: null,
      },
      tx
    )
    suggested += 1
  }
  return suggested
}

/**
 * Suggest recurring items from a household's recent lines.
 * @param tenantId - The household.
 * @param today - `YYYY-MM-DD`, the household's today.
 * @returns How many suggestions were stored.
 */
export async function detectRecurring(
  tenantId: string,
  today: string
): Promise<{ suggested: number }> {
  return { suggested: await withTransaction((tx) => detectIn(tenantId, today, tx)) }
}

/**
 * Suggest recurring items on an editor's request.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param now - The moment "today" is read at (Asia/Kolkata). Defaults to now.
 * @returns How many suggestions were stored.
 * @throws {HttpError} 404 when the actor is not a member; 403 below editor.
 */
export async function detectRecurringForActor(
  actor: Actor,
  tenantId: string,
  now: Date = new Date()
): Promise<{ suggested: number }> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    return { suggested: await detectIn(tenantId, today, tx) }
  })
}

/**
 * Detect after a change that already committed; logs a failure and never throws.
 * @param tenantId - The household.
 */
export async function detectRecurringQuietly(tenantId: string): Promise<void> {
  try {
    await detectRecurring(tenantId, isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE))
  } catch (error) {
    logger.error('Recurring detection failed; the next pass decides again', { error, tenantId })
  }
}
