/**
 * @file Query access to `finance_expected_items`. Every query takes the
 * tenant, so no lookup can reach another household's items.
 */
import { and, arrayOverlaps, asc, eq, gte, inArray, isNull, lte, max, not, sql } from 'drizzle-orm'
import type {
  ExpectedItemDirection,
  ExpectedItemStatus,
  FinanceTransactionFlag,
} from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import { financeCategoryModel } from '@/database/models/finance-category.model'
import {
  financeExpectedItemModel,
  type FinanceExpectedItem,
  type NewFinanceExpectedItem,
} from '@/database/models/finance-expected-item.model'
import { financeTransactionModel } from '@/database/models/finance-transaction.model'
import { db, type DbExecutor } from '@/services/database.service'

const item = financeExpectedItemModel

/**
 * The columns an expected item update may change.
 */
export type FinanceExpectedItemChanges = Partial<
  Pick<
    FinanceExpectedItem,
    | 'accountId'
    | 'name'
    | 'direction'
    | 'amountMinor'
    | 'schedule'
    | 'startsOn'
    | 'endsOn'
    | 'categoryId'
    | 'matchMerchant'
    | 'status'
  >
>

/**
 * The flags that keep a line out of recurring detection: a card bill payment,
 * interest, a fee and a refund are not commitments.
 */
const UNDETECTED_FLAGS: FinanceTransactionFlag[] = ['card_payment', 'interest', 'fee', 'refund']

/**
 * One line detection reads.
 */
export interface DetectionLineRow {
  accountId: string
  direction: 'outflow' | 'inflow'
  merchant: string
  postedOn: string
  amountMinor: number
  categoryId: string | null
}

/**
 * Which items already cover a group of lines.
 */
export interface ItemCoverage {
  accountId: string
  direction: ExpectedItemDirection
  matchMerchant: string | null
}

/**
 * A live item with its account's and category's names.
 */
export interface ExpectedItemRow extends FinanceExpectedItem {
  accountName: string
  categoryName: string | null
}

/**
 * The condition for a tenant's live items.
 * @param tenantId - The tenant.
 * @returns The condition.
 */
function liveIn(tenantId: string) {
  return and(eq(item.tenantId, tenantId), isNull(item.deletedAt))
}

/**
 * Query access to `finance_expected_items`.
 */
export class FinanceExpectedItemRepository {
  /**
   * One live item of a tenant.
   * @param tenantId - The tenant.
   * @param id - The item.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the tenant has no such live item.
   */
  async findLive(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceExpectedItem | undefined> {
    const [row] = await executor
      .select()
      .from(item)
      .where(and(liveIn(tenantId), eq(item.id, id)))
    return row
  }

  /**
   * Add an item.
   * @param values - The row.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The inserted row.
   */
  async insert(
    values: NewFinanceExpectedItem,
    executor: DbExecutor = db
  ): Promise<FinanceExpectedItem> {
    const [row] = await executor.insert(item).values(values).returning()
    if (!row) throw new Error('Insert returned no row.')
    return row
  }

  /**
   * Change a live item's columns.
   * @param tenantId - The tenant.
   * @param id - The item.
   * @param values - The columns to change.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the tenant has no such live item.
   */
  async update(
    tenantId: string,
    id: string,
    values: FinanceExpectedItemChanges,
    executor: DbExecutor = db
  ): Promise<FinanceExpectedItem | undefined> {
    const [row] = await executor
      .update(item)
      .set({ ...values, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(item.id, id)))
      .returning()
    return row
  }

  /**
   * Soft-delete a live item.
   * @param tenantId - The tenant.
   * @param id - The item.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when a live item was deleted.
   */
  async softDelete(tenantId: string, id: string, executor: DbExecutor = db): Promise<boolean> {
    const rows = await executor
      .update(item)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(item.id, id)))
      .returning({ id: item.id })
    return rows.length > 0
  }

  /**
   * The household's live items on live accounts, with the account's and
   * category's names.
   * @param tenantId - The household.
   * @param statuses - The statuses to list.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The items by name.
   */
  async listLive(
    tenantId: string,
    statuses: readonly ExpectedItemStatus[],
    executor: DbExecutor = db
  ): Promise<ExpectedItemRow[]> {
    const rows = await executor
      .select({
        item,
        accountName: financeAccountModel.name,
        categoryName: financeCategoryModel.name,
      })
      .from(item)
      .innerJoin(
        financeAccountModel,
        and(
          eq(financeAccountModel.tenantId, item.tenantId),
          eq(financeAccountModel.id, item.accountId),
          isNull(financeAccountModel.deletedAt)
        )
      )
      .leftJoin(
        financeCategoryModel,
        and(
          eq(financeCategoryModel.tenantId, item.tenantId),
          eq(financeCategoryModel.id, item.categoryId)
        )
      )
      .where(and(liveIn(tenantId), inArray(item.status, [...statuses])))
      .orderBy(asc(item.name), asc(item.id))
    return rows.map((row) => ({
      ...row.item,
      accountName: row.accountName,
      categoryName: row.categoryName,
    }))
  }

  /**
   * The lines recurring detection reads: the household's lines on live
   * savings accounts from a day on, without card payments, interest, fees and
   * refunds, oldest first.
   * @param tenantId - The household.
   * @param from - The first day, `YYYY-MM-DD`.
   * @param to - The last day, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The lines.
   */
  async listDetectionLines(
    tenantId: string,
    from: string,
    to: string,
    executor: DbExecutor = db
  ): Promise<DetectionLineRow[]> {
    const line = financeTransactionModel
    const withoutFlags = not(arrayOverlaps(line.flags, UNDETECTED_FLAGS))
    const rows = await executor
      .select({
        accountId: line.accountId,
        direction: line.direction,
        merchant: line.merchant,
        postedOn: line.postedOn,
        amountMinor: line.amountMinor,
        categoryId: line.categoryId,
      })
      .from(line)
      .innerJoin(
        financeAccountModel,
        and(
          eq(financeAccountModel.tenantId, line.tenantId),
          eq(financeAccountModel.id, line.accountId),
          eq(financeAccountModel.kind, 'savings'),
          isNull(financeAccountModel.deletedAt)
        )
      )
      .where(
        and(
          eq(line.tenantId, tenantId),
          gte(line.postedOn, from),
          lte(line.postedOn, to),
          withoutFlags
        )
      )
      .orderBy(asc(line.postedOn), asc(line.id))
    return rows.map((row) => ({
      ...row,
      direction: row.direction === 'debit' ? 'outflow' : 'inflow',
    }))
  }

  /**
   * The day of each live savings account's latest line of any kind, card
   * payments, interest and fees included.
   * @param tenantId - The household.
   * @param to - The last day counted, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The day by account id; accounts without lines are absent.
   */
  async latestPostedByAccount(
    tenantId: string,
    to: string,
    executor: DbExecutor = db
  ): Promise<Map<string, string>> {
    const line = financeTransactionModel
    const rows = await executor
      .select({ accountId: line.accountId, latest: max(line.postedOn) })
      .from(line)
      .innerJoin(
        financeAccountModel,
        and(
          eq(financeAccountModel.tenantId, line.tenantId),
          eq(financeAccountModel.id, line.accountId),
          eq(financeAccountModel.kind, 'savings'),
          isNull(financeAccountModel.deletedAt)
        )
      )
      .where(and(eq(line.tenantId, tenantId), lte(line.postedOn, to)))
      .groupBy(line.accountId)
    return new Map(
      rows.flatMap((row) => (row.latest === null ? [] : [[row.accountId, row.latest]]))
    )
  }

  /**
   * The account, direction and merchant of every non-deleted item of any
   * status, which a detected group must not repeat.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns One entry per item.
   */
  async listCoverage(tenantId: string, executor: DbExecutor = db): Promise<ItemCoverage[]> {
    return executor
      .select({
        accountId: item.accountId,
        direction: item.direction,
        matchMerchant: item.matchMerchant,
      })
      .from(item)
      .where(liveIn(tenantId))
  }
}
