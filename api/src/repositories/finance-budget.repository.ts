/**
 * @file Query access to `finance_budgets` and the progress of each budget in
 * a month. Every query takes the tenant, so no lookup can reach another
 * household's budgets. Spending comes from the shared `spendLinesCte`, so a
 * budget counts exactly what the dashboard counts; a budget on a category
 * counts the lines of that category and of every category under it.
 */
import { and, eq, isNull, sql } from 'drizzle-orm'
import {
  BUDGET_EXISTS_CODE,
  BUDGET_EXISTS_MESSAGE,
  BUDGET_SPEND_ACCOUNT_KINDS,
} from '@/constants/finance.constants'
import {
  financeBudgetModel,
  type FinanceBudget,
  type NewFinanceBudget,
} from '@/database/models/finance-budget.model'
import { HttpError } from '@/errors/http-error'
import { isUniqueViolation } from '@/errors/postgres-errors'
import { spendLinesCte } from '@/repositories/finance-spend.sql'
import { db, type DbExecutor } from '@/services/database.service'

const budget = financeBudgetModel

/**
 * The columns a budget update may change.
 */
export type FinanceBudgetChanges = Partial<Pick<FinanceBudget, 'amountMinor' | 'warnPct'>>

/**
 * One budget with what was spent against it in a month.
 */
export interface BudgetSpendRow {
  id: string
  categoryId: string
  categoryName: string
  memberId: string | null
  memberName: string | null
  amountMinor: number
  warnPct: number
  spentMinor: number
  threeMonthAverageMinor: number
}

/**
 * An account and the last day its imported statements reach.
 */
export interface AccountCoverageRow {
  accountId: string
  name: string
  periodEnd: string | null
}

/**
 * The condition for a tenant's live budgets.
 * @param tenantId - The tenant.
 * @returns The condition.
 */
function liveIn(tenantId: string) {
  return and(eq(budget.tenantId, tenantId), isNull(budget.deletedAt))
}

/**
 * Query access to `finance_budgets`.
 */
export class FinanceBudgetRepository {
  /**
   * One live budget of a tenant.
   * @param tenantId - The tenant.
   * @param id - The budget.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the tenant has no such live budget.
   */
  async findLive(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceBudget | undefined> {
    const [row] = await executor
      .select()
      .from(budget)
      .where(and(liveIn(tenantId), eq(budget.id, id)))
    return row
  }

  /**
   * Add a budget.
   * @param values - The row.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The inserted row.
   * @throws {HttpError} 409 `BUDGET_EXISTS` when a live budget has the same category and person.
   */
  async insert(values: NewFinanceBudget, executor: DbExecutor = db): Promise<FinanceBudget> {
    try {
      const [row] = await executor.insert(budget).values(values).returning()
      if (!row) throw new Error('Insert returned no row.')
      return row
    } catch (error) {
      if (isUniqueViolation(error, 'finance_budgets_tenant_category_member_unique')) {
        throw new HttpError(BUDGET_EXISTS_MESSAGE, 409, BUDGET_EXISTS_CODE)
      }
      throw error
    }
  }

  /**
   * Change a live budget's columns.
   * @param tenantId - The tenant.
   * @param id - The budget.
   * @param values - The columns to change.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the tenant has no such live budget.
   */
  async update(
    tenantId: string,
    id: string,
    values: FinanceBudgetChanges,
    executor: DbExecutor = db
  ): Promise<FinanceBudget | undefined> {
    const [row] = await executor
      .update(budget)
      .set({ ...values, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(budget.id, id)))
      .returning()
    return row
  }

  /**
   * Soft-delete a live budget.
   * @param tenantId - The tenant.
   * @param id - The budget.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when a live budget was deleted.
   */
  async softDelete(tenantId: string, id: string, executor: DbExecutor = db): Promise<boolean> {
    const rows = await executor
      .update(budget)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(budget.id, id)))
      .returning({ id: budget.id })
    return rows.length > 0
  }

  /**
   * The household's live budgets on spend categories with what each spent in
   * a month and its average over the three months before it. A budget whose
   * category is no longer a spend category is left out.
   * @param tenantId - The household.
   * @param month - The month's first and last day, `YYYY-MM-DD`.
   * @param before - The first day of the three months before it, and the last day of the month before it.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows, by category then person.
   */
  async spendByBudget(
    tenantId: string,
    month: { from: string; to: string },
    before: { from: string; to: string },
    executor: DbExecutor = db
  ): Promise<BudgetSpendRow[]> {
    const [row] = await executor.execute<{ rows: BudgetSpendRow[] }>(sql`
      with recursive live as (
        select b.id, b.category_id, b.member_id
        from finance_budgets b
        join finance_categories c
          on c.tenant_id = b.tenant_id and c.id = b.category_id and c.kind = 'spend'
        where b.tenant_id = ${tenantId} and b.deleted_at is null
      ),
      tree (budget_id, category_id) as (
        select id, category_id from live
        union all
        select t.budget_id, c.id
        from tree t
        join finance_categories c on c.tenant_id = ${tenantId} and c.parent_id = t.category_id
      ),
      lines as (${spendLinesCte(tenantId, before.from, month.to)}),
      sums as (
        select t.budget_id,
          coalesce(sum(l.spend) filter (
            where l.posted_on between ${month.from}::date and ${month.to}::date), 0) as spent,
          coalesce(sum(l.spend) filter (
            where l.posted_on between ${before.from}::date and ${before.to}::date), 0) as prior
        from tree t
        join live b on b.id = t.budget_id
        join lines l on l.category_id = t.category_id
          and (b.member_id is null or l.member_id = b.member_id)
        group by t.budget_id
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', b.id, 'categoryId', b.category_id, 'categoryName', c.name,
        'memberId', b.member_id, 'memberName', m.display_name,
        'amountMinor', b.amount_minor, 'warnPct', b.warn_pct,
        'spentMinor', coalesce(s.spent, 0),
        'threeMonthAverageMinor', round(coalesce(s.prior, 0) / 3.0)
      ) order by c.name, m.display_name nulls first, b.id), '[]'::jsonb) as rows
      from finance_budgets b
      join live on live.id = b.id
      join finance_categories c on c.tenant_id = b.tenant_id and c.id = b.category_id
      left join finance_members m on m.tenant_id = b.tenant_id and m.id = b.member_id
      left join sums s on s.budget_id = b.id`)
    return row?.rows ?? []
  }

  /**
   * What a category (with every category under it), optionally for one
   * person, spent on average a month over a span of three months: the same
   * rule as a budget row's `threeMonthAverageMinor`.
   * @param tenantId - The household.
   * @param categoryId - The category.
   * @param memberId - The person, or null for the household.
   * @param before - The first day of the three months and the last day of the third.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The average in paise, rounded.
   */
  async threeMonthAverage(
    tenantId: string,
    categoryId: string,
    memberId: string | null,
    before: { from: string; to: string },
    executor: DbExecutor = db
  ): Promise<number> {
    const [row] = await executor.execute<{ average: number }>(sql`
      with recursive tree (category_id) as (
        select ${categoryId}::varchar(36)
        union all
        select c.id
        from tree t
        join finance_categories c on c.tenant_id = ${tenantId} and c.parent_id = t.category_id
      ),
      lines as (${spendLinesCte(tenantId, before.from, before.to)})
      select round(coalesce(sum(l.spend), 0) / 3.0)::float8 as average
      from lines l
      join tree t on t.category_id = l.category_id
      where (${memberId}::text is null or l.member_id = ${memberId})`)
    return row?.average ?? 0
  }

  /**
   * The household's spending accounts with the last day of their imported
   * statements, which tells how fresh the progress figures are.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns One row per live savings, card or prepaid account, by name.
   */
  async accountCoverage(
    tenantId: string,
    executor: DbExecutor = db
  ): Promise<AccountCoverageRow[]> {
    const rows = await executor.execute<{
      account_id: string
      name: string
      period_end: string | null
    }>(sql`
      select a.id as account_id, a.name, max(s.period_end)::text as period_end
      from finance_accounts a
      left join finance_statements s
        on s.tenant_id = a.tenant_id and s.account_id = a.id
        and s.status in ('imported', 'needs_review')
      where a.tenant_id = ${tenantId} and a.deleted_at is null
        and a.kind in (${sql.join(
          BUDGET_SPEND_ACCOUNT_KINDS.map((kind) => sql`${kind}`),
          sql`, `
        )})
      group by a.id, a.name
      order by a.name, a.id`)
    return rows.map((row) => ({
      accountId: row.account_id,
      name: row.name,
      periodEnd: row.period_end,
    }))
  }
}
