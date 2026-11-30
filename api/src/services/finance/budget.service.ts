/**
 * @file Monthly budgets: the editor's writes and the progress of every budget
 * in a month. Progress counts the shared definition of spending
 * (`spendLinesCte`), a parent category's budget includes its children, and the
 * month is a calendar month of `posted_on`. Money is whole paise; `pct` is
 * rounded for display only, so a threshold decision compares
 * `spentMinor * 100 >= amountMinor * pct` in integers.
 */
import {
  BUDGET_CATEGORY_INVALID_MESSAGE,
  FINANCE_ALERT_TIME_ZONE,
  OWNER_MEMBER_INVALID_MESSAGE,
} from '@/constants/finance.constants'
import type { FinanceBudget } from '@/database/models/finance-budget.model'
import { notFoundError } from '@/errors/not-found-errors'
import { FinanceBudgetRepository } from '@/repositories/finance-budget.repository'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import { FinanceMemberRepository } from '@/repositories/finance-member.repository'
import { record } from '@/services/audit.service'
import { db, withTransaction, type DbExecutor } from '@/services/database.service'
import { fieldError } from '@/services/finance/categorisation.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import type { Actor } from '@/types/actor'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import type {
  BudgetAverageQuery,
  CreateBudgetInput,
  UpdateBudgetInput,
} from '@/validators/finance.validators'

const budgetRepository = new FinanceBudgetRepository()
const categoryRepository = new FinanceCategoryRepository()
const memberRepository = new FinanceMemberRepository()

/**
 * A budget with its progress in a month.
 */
export interface BudgetProgress {
  id: string
  categoryId: string
  categoryName: string
  memberId: string | null
  memberName: string | null
  amountMinor: number
  warnPct: number
  spentMinor: number
  remainingMinor: number
  pct: number
  expectedByTodayMinor: number | null
  threeMonthAverageMinor: number
}

/**
 * An account and the last day its imported statements reach.
 */
interface BudgetDataThrough {
  accountId: string
  name: string
  periodEnd: string | null
}

/**
 * The budgets page's data for a month.
 */
export interface BudgetsOverview {
  month: string
  dataThrough: BudgetDataThrough[]
  /** Accounts with no imported statement reaching the month's first day (coverage `none`). */
  uncoveredAccountIds: string[]
  /** Accounts whose latest statement ends inside the month, before its last day or today (coverage `partial`). */
  partialAccountIds: string[]
  budgets: BudgetProgress[]
}

/**
 * How far an account's imported statements reach into a month.
 */
type CoverageStatus = 'covered' | 'partial' | 'none'

/**
 * The household's current month, `YYYY-MM`, by the Asia/Kolkata calendar.
 * @param now - The moment. Defaults to now.
 * @returns The month.
 */
export function currentMonth(now: Date = new Date()): string {
  return isoDayInZone(now, FINANCE_ALERT_TIME_ZONE).slice(0, 7)
}

/**
 * A calendar day as `YYYY-MM-DD`; a month or day out of range rolls over.
 * @param year - The year.
 * @param month - The month, 1 to 12.
 * @param dayOfMonth - The day of the month; 0 is the last day of the month before.
 * @returns The day.
 */
function day(year: number, month: number, dayOfMonth: number): string {
  return new Date(Date.UTC(year, month - 1, dayOfMonth)).toISOString().slice(0, 10)
}

/**
 * A month's first and last days, and the span of the three full months before it.
 * @param month - `YYYY-MM`.
 * @returns The days as `YYYY-MM-DD`, and the days in the month.
 */
export function monthSpan(month: string): {
  month: { from: string; to: string }
  before: { from: string; to: string }
  days: number
} {
  const [year, number] = month.split('-').map(Number) as [number, number]
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate()
  return {
    month: { from: day(year, number, 1), to: day(year, number, days) },
    before: { from: day(year, number - 3, 1), to: day(year, number, 0) },
    days,
  }
}

/**
 * Display percentage: spending against the amount, one decimal, never below 0.
 * @param spentMinor - Net spending (negative after a larger refund).
 * @param amountMinor - The budget.
 * @returns The percentage.
 */
function displayPct(spentMinor: number, amountMinor: number): number {
  return Math.round((Math.max(spentMinor, 0) * 1000) / amountMinor) / 10
}

/**
 * How far an account's statements reach into a month. Pure.
 * @param periodEnd - The last day of the account's imported statements, or null.
 * @param month - `YYYY-MM`.
 * @param today - Today, `YYYY-MM-DD` (Asia/Kolkata).
 * @returns `none` when no statement reaches the month's first day; `partial` when the latest
 * ends inside the month before its last day (before today, in the current month); else `covered`.
 */
export function coverageStatus(
  periodEnd: string | null,
  month: string,
  today: string
): CoverageStatus {
  const span = monthSpan(month).month
  const needed = today.slice(0, 7) === month ? today : span.to
  if (periodEnd === null || periodEnd < span.from) return 'none'
  return periodEnd < needed ? 'partial' : 'covered'
}

/**
 * Every live budget's progress in a month.
 * @param tenantId - The household.
 * @param month - `YYYY-MM`.
 * @param today - Today, `YYYY-MM-DD` (Asia/Kolkata); decides whether the month is the current one.
 * @param executor - Where to run the queries. Defaults to the pool.
 * @returns The budgets by category then person; `expectedByTodayMinor` is set only in the current month.
 */
export async function budgetProgress(
  tenantId: string,
  month: string,
  today: string,
  executor?: DbExecutor
): Promise<BudgetProgress[]> {
  const span = monthSpan(month)
  const rows = await budgetRepository.spendByBudget(tenantId, span.month, span.before, executor)
  const isCurrent = today.slice(0, 7) === month
  const dayOfMonth = Number(today.slice(8, 10))
  return rows.map((row) => ({
    ...row,
    remainingMinor: row.amountMinor - row.spentMinor,
    pct: displayPct(row.spentMinor, row.amountMinor),
    expectedByTodayMinor: isCurrent ? Math.round((row.amountMinor * dayOfMonth) / span.days) : null,
  }))
}

/**
 * The budgets page's data: progress plus how far each account's statements
 * reach the month (see `coverageStatus`): `uncoveredAccountIds` lists the
 * accounts with none, `partialAccountIds` those that stop inside it. Today is
 * read once and used for both.
 * @param tenantId - The household.
 * @param month - `YYYY-MM`, the current month when absent.
 * @returns The overview.
 */
export async function getBudgets(tenantId: string, month?: string): Promise<BudgetsOverview> {
  const today = isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE)
  const shown = month ?? today.slice(0, 7)
  const [budgets, dataThrough] = await Promise.all([
    budgetProgress(tenantId, shown, today),
    budgetRepository.accountCoverage(tenantId),
  ])
  /**
   * The accounts whose coverage of the month is `status`.
   * @param status - The coverage.
   * @returns Their ids.
   */
  const withStatus = (status: CoverageStatus): string[] =>
    dataThrough
      .filter((account) => coverageStatus(account.periodEnd, shown, today) === status)
      .map((account) => account.accountId)
  return {
    month: shown,
    dataThrough,
    uncoveredAccountIds: withStatus('none'),
    partialAccountIds: withStatus('partial'),
    budgets,
  }
}

/**
 * Check a budget's category and person belong to the household.
 * @param tenantId - The household.
 * @param input - The category and optional person.
 * @param executor - The transaction.
 * @throws {HttpError} 400 on `categoryId` unless it is a spend category of the household; on `memberId` unless a person of it.
 */
async function assertTargetsValid(
  tenantId: string,
  input: Pick<CreateBudgetInput, 'categoryId' | 'memberId'>,
  executor: DbExecutor
): Promise<void> {
  const category = await categoryRepository.findById(tenantId, input.categoryId, executor)
  if (category?.kind !== 'spend') {
    throw fieldError('categoryId', BUDGET_CATEGORY_INVALID_MESSAGE)
  }
  if (input.memberId && !(await memberRepository.findById(tenantId, input.memberId, executor))) {
    throw fieldError('memberId', OWNER_MEMBER_INVALID_MESSAGE)
  }
}

/**
 * The three-month average a new budget would start from: what the category
 * (with its children), for the person or the household, spent a month on
 * average in the three full months before `month`. The same rule as a budget
 * row's `threeMonthAverageMinor`.
 * @param tenantId - The household.
 * @param input - The category, optional person and optional month (the current month when absent).
 * @param input.categoryId - The category.
 * @param input.memberId - The person; the household when absent.
 * @param input.month - `YYYY-MM`.
 * @returns The average in paise.
 * @throws {HttpError} 400 on `categoryId` unless a spend category of the household; on `memberId` unless a person of it.
 */
export async function getBudgetAverage(
  tenantId: string,
  input: BudgetAverageQuery
): Promise<{ threeMonthAverageMinor: number }> {
  await assertTargetsValid(tenantId, input, db)
  const month = input.month ?? currentMonth()
  return {
    threeMonthAverageMinor: await budgetRepository.threeMonthAverage(
      tenantId,
      input.categoryId,
      input.memberId ?? null,
      monthSpan(month).before
    ),
  }
}

/**
 * Add a budget.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param input - The validated budget.
 * @returns The budget as saved.
 * @throws {HttpError} 400 on a category or person not of the household; 409 `BUDGET_EXISTS`; 404 when the actor is not a member; 403 below editor.
 */
export async function createBudget(
  actor: Actor,
  tenantId: string,
  input: CreateBudgetInput
): Promise<FinanceBudget> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    await assertTargetsValid(tenantId, input, tx)
    const created = await budgetRepository.insert(
      {
        tenantId,
        categoryId: input.categoryId,
        memberId: input.memberId ?? null,
        amountMinor: input.amountMinor,
        warnPct: input.warnPct,
        createdByUserId: actor.userId,
      },
      tx
    )
    await record(
      {
        action: 'finance.budget_created',
        actor,
        access: 'member',
        tenantId,
        targetId: created.id,
        metadata: { categoryId: input.categoryId },
      },
      tx
    )
    return created
  })
}

/**
 * Change a budget's amount or warning percentage.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param budgetId - The budget.
 * @param input - The validated changes.
 * @returns The budget as saved.
 * @throws {HttpError} 404 when the household has no such live budget or the actor is not a member; 403 below editor.
 */
export async function updateBudget(
  actor: Actor,
  tenantId: string,
  budgetId: string,
  input: UpdateBudgetInput
): Promise<FinanceBudget> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const updated = await budgetRepository.update(
      tenantId,
      budgetId,
      {
        ...(input.amountMinor !== undefined && { amountMinor: input.amountMinor }),
        ...(input.warnPct !== undefined && { warnPct: input.warnPct }),
      },
      tx
    )
    if (!updated) throw notFoundError('financeBudget')
    await record(
      {
        action: 'finance.budget_updated',
        actor,
        access: 'member',
        tenantId,
        targetId: budgetId,
        metadata: { changed: Object.keys(input) },
      },
      tx
    )
    return updated
  })
}

/**
 * Remove a budget (soft delete).
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param budgetId - The budget.
 * @throws {HttpError} 404 when the household has no such live budget or the actor is not a member; 403 below editor.
 */
export async function deleteBudget(
  actor: Actor,
  tenantId: string,
  budgetId: string
): Promise<void> {
  await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    if (!(await budgetRepository.softDelete(tenantId, budgetId, tx))) {
      throw notFoundError('financeBudget')
    }
    await record(
      {
        action: 'finance.budget_deleted',
        actor,
        access: 'member',
        tenantId,
        targetId: budgetId,
        metadata: {},
      },
      tx
    )
  })
}
