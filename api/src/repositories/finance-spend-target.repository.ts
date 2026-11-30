/**
 * @file Query access to `finance_spend_targets` and what each target has
 * spent. Every query takes the tenant, so no lookup can reach another
 * household's targets. Spending comes from the shared `spendLinesCte`; a
 * target counts one account's lines in its period, leaving out interest and
 * fee lines and the lines of the excluded categories and everything under them.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { financeAccountModel } from '@/database/models/finance-account.model'
import {
  financeSpendTargetModel,
  type FinanceSpendTarget,
  type NewFinanceSpendTarget,
} from '@/database/models/finance-spend-target.model'
import { spendLinesCte } from '@/repositories/finance-spend.sql'
import { db, type DbExecutor } from '@/services/database.service'

const target = financeSpendTargetModel

/**
 * The columns a spend target update may change.
 */
export type FinanceSpendTargetChanges = Partial<
  Pick<
    FinanceSpendTarget,
    'accountId' | 'name' | 'amountMinor' | 'startsOn' | 'endsOn' | 'excludedCategoryIds'
  >
>

/**
 * A live target with its account's name and kind.
 */
export interface SpendTargetRow extends FinanceSpendTarget {
  accountName: string
  accountKind: string
}

/**
 * The days a target's recent pace is read over; null when the account has no
 * imported statement yet.
 */
export interface RecentWindow {
  id: string
  from: string | null
  to: string | null
}

/**
 * What one target spent.
 */
export interface SpendTargetTotals {
  id: string
  spentMinor: number
  interestMinor: number
  recentMinor: number
}

/**
 * The condition for a tenant's live targets.
 * @param tenantId - The tenant.
 * @returns The condition.
 */
function liveIn(tenantId: string) {
  return and(eq(target.tenantId, tenantId), isNull(target.deletedAt))
}

/**
 * Query access to `finance_spend_targets`.
 */
export class FinanceSpendTargetRepository {
  /**
   * One live target of a tenant.
   * @param tenantId - The tenant.
   * @param id - The target.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the tenant has no such live target.
   */
  async findLive(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceSpendTarget | undefined> {
    const [row] = await executor
      .select()
      .from(target)
      .where(and(liveIn(tenantId), eq(target.id, id)))
    return row
  }

  /**
   * Add a target.
   * @param values - The row.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The inserted row.
   */
  async insert(
    values: NewFinanceSpendTarget,
    executor: DbExecutor = db
  ): Promise<FinanceSpendTarget> {
    const [row] = await executor.insert(target).values(values).returning()
    if (!row) throw new Error('Insert returned no row.')
    return row
  }

  /**
   * Change a live target's columns.
   * @param tenantId - The tenant.
   * @param id - The target.
   * @param values - The columns to change.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the tenant has no such live target.
   */
  async update(
    tenantId: string,
    id: string,
    values: FinanceSpendTargetChanges,
    executor: DbExecutor = db
  ): Promise<FinanceSpendTarget | undefined> {
    const [row] = await executor
      .update(target)
      .set({ ...values, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(target.id, id)))
      .returning()
    return row
  }

  /**
   * Soft-delete a live target.
   * @param tenantId - The tenant.
   * @param id - The target.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when a live target was deleted.
   */
  async softDelete(tenantId: string, id: string, executor: DbExecutor = db): Promise<boolean> {
    const rows = await executor
      .update(target)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(target.id, id)))
      .returning({ id: target.id })
    return rows.length > 0
  }

  /**
   * The household's live targets on live accounts.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The targets by end date, then name.
   */
  async listLive(tenantId: string, executor: DbExecutor = db): Promise<SpendTargetRow[]> {
    const rows = await executor
      .select({
        target,
        accountName: financeAccountModel.name,
        accountKind: financeAccountModel.kind,
      })
      .from(target)
      .innerJoin(
        financeAccountModel,
        and(
          eq(financeAccountModel.tenantId, target.tenantId),
          eq(financeAccountModel.id, target.accountId),
          isNull(financeAccountModel.deletedAt)
        )
      )
      .where(liveIn(tenantId))
      .orderBy(asc(target.endsOn), asc(target.name), asc(target.id))
    return rows.map((row) => ({
      ...row.target,
      accountName: row.accountName,
      accountKind: row.accountKind,
    }))
  }

  /**
   * What each live target spent in its period, the interest and fees on its
   * account in the period, and what it spent in its recent window.
   * @param tenantId - The household.
   * @param span - The earliest start and latest end among the targets, `YYYY-MM-DD`.
   * @param span.from - The earliest start.
   * @param span.to - The latest end.
   * @param windows - Each target's recent window.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns One row per live target.
   */
  async totals(
    tenantId: string,
    span: { from: string; to: string },
    windows: RecentWindow[],
    executor: DbExecutor = db
  ): Promise<SpendTargetTotals[]> {
    const [row] = await executor.execute<{ rows: SpendTargetTotals[] }>(sql`
      with recursive tgt as (
        select id, account_id, starts_on, ends_on, excluded_category_ids
        from finance_spend_targets
        where tenant_id = ${tenantId} and deleted_at is null
      ),
      win as (
        select * from jsonb_to_recordset(${JSON.stringify(windows)}::jsonb)
          as w(id text, "from" date, "to" date)
      ),
      excluded (target_id, category_id) as (
        select id, unnest(excluded_category_ids) from tgt
        union all
        select e.target_id, c.id
        from excluded e
        join finance_categories c on c.tenant_id = ${tenantId} and c.parent_id = e.category_id
      ),
      lines as (${spendLinesCte(tenantId, span.from, span.to)}),
      scoped as (
        select t.id as target_id, l.posted_on, l.spend,
          l.flags && array['interest', 'fee']::text[] as finance_charge,
          exists (
            select 1 from excluded e where e.target_id = t.id and e.category_id = l.category_id
          ) as is_excluded
        from tgt t
        join lines l on l.account_id = t.account_id
          and l.posted_on between t.starts_on and t.ends_on
      )
      select coalesce(jsonb_agg(to_jsonb(totals) order by totals."id"), '[]'::jsonb) as rows
      from (
        select t.id as "id",
          coalesce(sum(s.spend) filter (
            where not s.finance_charge and not s.is_excluded), 0) as "spentMinor",
          coalesce(sum(s.spend) filter (where s.finance_charge), 0) as "interestMinor",
          coalesce(sum(s.spend) filter (
            where not s.finance_charge and not s.is_excluded
              and s.posted_on between w."from" and w."to"), 0) as "recentMinor"
        from tgt t
        left join win w on w.id = t.id
        left join scoped s on s.target_id = t.id
        group by t.id, w."from", w."to"
      ) totals`)
    return row?.rows ?? []
  }
}
