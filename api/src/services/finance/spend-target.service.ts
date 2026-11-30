/**
 * @file Spend targets: the editor's writes and each target's progress (an
 * amount to spend on one account between two days, such as a card's
 * retention criterion). Eligible spend is the shared definition
 * (`spendLinesCte`) on the target's account in its period, minus interest and
 * fee lines (reported apart) and the excluded categories. Money is whole
 * paise; `pct` is rounded for display only.
 */
import {
  FINANCE_ALERT_TIME_ZONE,
  SPEND_TARGET_ACCOUNT_INVALID_MESSAGE,
  SPEND_TARGET_ACCOUNT_KINDS,
  SPEND_TARGET_CATEGORY_INVALID_MESSAGE,
  SPEND_TARGET_PERIOD_INVALID_MESSAGE,
  SPEND_TARGET_RECENT_DAYS,
} from '@/constants/finance.constants'
import type { FinanceSpendTarget } from '@/database/models/finance-spend-target.model'
import { notFoundError } from '@/errors/not-found-errors'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import { FinanceBudgetRepository } from '@/repositories/finance-budget.repository'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import {
  FinanceSpendTargetRepository,
  type FinanceSpendTargetChanges,
  type RecentWindow,
} from '@/repositories/finance-spend-target.repository'
import { record } from '@/services/audit.service'
import { withTransaction, type DbExecutor } from '@/services/database.service'
import { fieldError } from '@/services/finance/categorisation.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import type { Actor } from '@/types/actor'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import type {
  CreateSpendTargetInput,
  UpdateSpendTargetInput,
} from '@/validators/finance.validators'

const accountRepository = new FinanceAccountRepository()
const budgetRepository = new FinanceBudgetRepository()
const categoryRepository = new FinanceCategoryRepository()
const targetRepository = new FinanceSpendTargetRepository()

/**
 * Days in a month for the pace: 365.25 / 12, rounded as the spec states.
 */
const DAYS_PER_MONTH = 30.44

const DAY_MS = 86_400_000

/**
 * Where a target stands.
 */
type SpendTargetStatus = 'not_started' | 'on_track' | 'behind' | 'reached' | 'ended_short'

/**
 * What `computeTargetProgress` reads.
 */
export interface TargetProgressInput {
  amountMinor: number
  startsOn: string
  endsOn: string
  today: string
  spentMinor: number
  recentNinetyDayMinor: number
}

/**
 * The pace and projection of one target.
 */
export interface TargetProgressFigures {
  remainingMinor: number
  pct: number
  monthsLeft: number
  requiredMonthlyMinor: number | null
  recentMonthlyMinor: number
  projectedMinor: number
  status: SpendTargetStatus
}

/**
 * A target with what it spent and its pace.
 */
export interface TargetProgress extends TargetProgressFigures {
  id: string
  name: string
  accountId: string
  accountName: string
  amountMinor: number
  startsOn: string
  endsOn: string
  excludedCategoryIds: string[]
  spentMinor: number
  interestMinor: number
  dataThrough: string | null
}

/**
 * The whole days since 1970 of a `YYYY-MM-DD` day.
 * @param value - The day.
 * @returns The day number.
 */
function dayNumber(value: string): number {
  return Math.floor(Date.parse(`${value}T00:00:00Z`) / DAY_MS)
}

/**
 * A `YYYY-MM-DD` day from its number.
 * @param number - Days since 1970.
 * @returns The day.
 */
function dayText(number: number): string {
  return new Date(number * DAY_MS).toISOString().slice(0, 10)
}

/**
 * The pace of a target as of a day. Pure.
 * @param input - The amount, period, today, spending, and the last 90 days' spending.
 * @returns The figures. `monthsLeft` is 0 once the period is over and at least 1 while it is open;
 * `requiredMonthlyMinor` is null once reached or over; the status is, in order, `reached`,
 * `not_started`, `ended_short`, `on_track` (projection reaches the amount) or `behind`.
 */
export function computeTargetProgress(input: TargetProgressInput): TargetProgressFigures {
  const { amountMinor, spentMinor, today } = input
  const isOver = today > input.endsOn
  const from = today < input.startsOn ? input.startsOn : today
  const daysLeft = dayNumber(input.endsOn) - dayNumber(from) + 1
  const monthsLeft = isOver ? 0 : Math.max(1, daysLeft / DAYS_PER_MONTH)
  const remainingMinor = Math.max(amountMinor - spentMinor, 0)
  const isReached = spentMinor >= amountMinor
  const recentMonthlyMinor = Math.round(input.recentNinetyDayMinor / 3)
  const projectedMinor = Math.round(spentMinor + recentMonthlyMinor * monthsLeft)
  let status: SpendTargetStatus = 'behind'
  if (isReached) status = 'reached'
  else if (today < input.startsOn) status = 'not_started'
  else if (isOver) status = 'ended_short'
  else if (projectedMinor >= amountMinor) status = 'on_track'
  return {
    remainingMinor,
    pct: Math.round((Math.max(spentMinor, 0) * 1000) / amountMinor) / 10,
    monthsLeft,
    requiredMonthlyMinor: isReached || isOver ? null : Math.ceil(remainingMinor / monthsLeft),
    recentMonthlyMinor,
    projectedMinor,
    status,
  }
}

/**
 * The days a target's recent pace is read over: the last 90 days ending at
 * the account's `dataThrough`, clipped to the period.
 * @param id - The target.
 * @param startsOn - The period's first day.
 * @param endsOn - The period's last day.
 * @param dataThrough - The last day of the account's imported statements.
 * @returns The window; empty when there is no data inside the period.
 */
function recentWindow(
  id: string,
  startsOn: string,
  endsOn: string,
  dataThrough: string | null
): RecentWindow {
  if (dataThrough === null) return { id, from: null, to: null }
  const to = dataThrough < endsOn ? dataThrough : endsOn
  if (to < startsOn) return { id, from: null, to: null }
  const earliest = dayText(dayNumber(to) - (SPEND_TARGET_RECENT_DAYS - 1))
  return { id, from: earliest > startsOn ? earliest : startsOn, to }
}

/**
 * Every live target's progress as of a day. A target whose account was
 * removed is left out.
 * @param tenantId - The household.
 * @param today - The day, `YYYY-MM-DD` (Asia/Kolkata).
 * @param executor - Where to run the queries. Defaults to the pool.
 * @returns The targets by end date then name.
 */
export async function targetProgress(
  tenantId: string,
  today: string,
  executor?: DbExecutor
): Promise<TargetProgress[]> {
  const targets = await targetRepository.listLive(tenantId, executor)
  if (targets.length === 0) return []
  const coverage = await budgetRepository.accountCoverage(tenantId, executor)
  const dataThroughOf = new Map(coverage.map((row) => [row.accountId, row.periodEnd]))
  const windows = targets.map((row) =>
    recentWindow(row.id, row.startsOn, row.endsOn, dataThroughOf.get(row.accountId) ?? null)
  )
  const starts = targets.map((row) => row.startsOn).toSorted()
  const ends = targets.map((row) => row.endsOn).toSorted()
  const span = { from: starts[0]!, to: ends.at(-1)! }
  const totalRows = await targetRepository.totals(tenantId, span, windows, executor)
  const totals = new Map(totalRows.map((row) => [row.id, row]))
  return targets.map((row) => {
    const spent = totals.get(row.id)
    const spentMinor = spent?.spentMinor ?? 0
    return {
      id: row.id,
      name: row.name,
      accountId: row.accountId,
      accountName: row.accountName,
      amountMinor: row.amountMinor,
      startsOn: row.startsOn,
      endsOn: row.endsOn,
      excludedCategoryIds: row.excludedCategoryIds,
      spentMinor,
      interestMinor: spent?.interestMinor ?? 0,
      dataThrough: dataThroughOf.get(row.accountId) ?? null,
      ...computeTargetProgress({
        amountMinor: row.amountMinor,
        startsOn: row.startsOn,
        endsOn: row.endsOn,
        today,
        spentMinor,
        recentNinetyDayMinor: spent?.recentMinor ?? 0,
      }),
    }
  })
}

/**
 * The spend targets page's data.
 * @param tenantId - The household.
 * @returns The targets with their progress as of today (Asia/Kolkata).
 */
export async function getSpendTargets(tenantId: string): Promise<{ targets: TargetProgress[] }> {
  const today = isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE)
  return { targets: await targetProgress(tenantId, today) }
}

/**
 * Check a target's account is a live card or savings account of the household.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param executor - The transaction.
 * @throws {HttpError} 400 on `accountId` when it is not.
 */
async function assertAccountValid(
  tenantId: string,
  accountId: string,
  executor: DbExecutor
): Promise<void> {
  const account = await accountRepository.findLive(tenantId, accountId, executor)
  if (!account || !(SPEND_TARGET_ACCOUNT_KINDS as readonly string[]).includes(account.kind)) {
    throw fieldError('accountId', SPEND_TARGET_ACCOUNT_INVALID_MESSAGE)
  }
}

/**
 * Check every excluded category belongs to the household.
 * @param tenantId - The household.
 * @param categoryIds - The categories.
 * @param executor - The transaction.
 * @throws {HttpError} 400 on `excludedCategoryIds` when one is not the household's.
 */
async function assertCategoriesValid(
  tenantId: string,
  categoryIds: string[],
  executor: DbExecutor
): Promise<void> {
  if (categoryIds.length === 0) return
  const categories = await categoryRepository.listByTenant(tenantId, executor)
  const known = new Set(categories.map((row) => row.id))
  if (categoryIds.some((id) => !known.has(id))) {
    throw fieldError('excludedCategoryIds', SPEND_TARGET_CATEGORY_INVALID_MESSAGE)
  }
}

/**
 * Add a spend target.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param input - The validated target.
 * @returns The target as saved.
 * @throws {HttpError} 400 on an account or category not the household's; 404 when the actor is not a member; 403 below editor.
 */
export async function createSpendTarget(
  actor: Actor,
  tenantId: string,
  input: CreateSpendTargetInput
): Promise<FinanceSpendTarget> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    await assertAccountValid(tenantId, input.accountId, tx)
    await assertCategoriesValid(tenantId, input.excludedCategoryIds, tx)
    const created = await targetRepository.insert(
      { ...input, tenantId, createdByUserId: actor.userId },
      tx
    )
    await record(
      {
        action: 'finance.spend_target_created',
        actor,
        access: 'member',
        tenantId,
        targetId: created.id,
        metadata: { accountId: input.accountId },
      },
      tx
    )
    return created
  })
}

/**
 * Change a spend target.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param targetId - The target.
 * @param input - The validated changes.
 * @returns The target as saved.
 * @throws {HttpError} 400 on an account or category not the household's or a period that ends before it starts; 404 when the household has no such live target or the actor is not a member; 403 below editor.
 */
export async function updateSpendTarget(
  actor: Actor,
  tenantId: string,
  targetId: string,
  input: UpdateSpendTargetInput
): Promise<FinanceSpendTarget> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await targetRepository.findLive(tenantId, targetId, tx)
    if (!current) throw notFoundError('financeSpendTarget')
    const startsOn = input.startsOn ?? current.startsOn
    const endsOn = input.endsOn ?? current.endsOn
    if (endsOn <= startsOn) throw fieldError('endsOn', SPEND_TARGET_PERIOD_INVALID_MESSAGE)
    if (input.accountId !== undefined && input.accountId !== current.accountId) {
      await assertAccountValid(tenantId, input.accountId, tx)
    }
    if (input.excludedCategoryIds) {
      await assertCategoriesValid(tenantId, input.excludedCategoryIds, tx)
    }
    const changes: FinanceSpendTargetChanges = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined)
    )
    const updated = await targetRepository.update(tenantId, targetId, changes, tx)
    if (!updated) throw notFoundError('financeSpendTarget')
    await record(
      {
        action: 'finance.spend_target_updated',
        actor,
        access: 'member',
        tenantId,
        targetId,
        metadata: { changed: Object.keys(changes) },
      },
      tx
    )
    return updated
  })
}

/**
 * Remove a spend target (soft delete).
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param targetId - The target.
 * @throws {HttpError} 404 when the household has no such live target or the actor is not a member; 403 below editor.
 */
export async function deleteSpendTarget(
  actor: Actor,
  tenantId: string,
  targetId: string
): Promise<void> {
  await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    if (!(await targetRepository.softDelete(tenantId, targetId, tx))) {
      throw notFoundError('financeSpendTarget')
    }
    await record(
      {
        action: 'finance.spend_target_deleted',
        actor,
        access: 'member',
        tenantId,
        targetId,
        metadata: {},
      },
      tx
    )
  })
}
