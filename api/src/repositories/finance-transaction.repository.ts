/**
 * @file Query access to `finance_transactions`. Every query takes the tenant,
 * so no lookup can reach another household's transactions. The import writes
 * through `insertNew`, which skips a line the account already holds.
 */
import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { CARD_BILL_CREDIT_PATTERNS } from '@/constants/finance-transfer.constants'
import type {
  FinanceAccountKind,
  FinanceCategorySource,
  FinanceTransactionDirection,
  FinanceTransactionFlag,
} from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import {
  financeTransactionModel,
  type FinanceTransaction,
  type NewFinanceTransaction,
} from '@/database/models/finance-transaction.model'
import { db, type DbExecutor } from '@/services/database.service'
import {
  defineList,
  listPage,
  searchCondition,
  type ListPage,
  type ListParams,
  type SortDef,
  type SortDirection,
} from '@/utilities/list-page.utilities'

const transaction = financeTransactionModel

/**
 * The most rows one insert carries: 500 rows of 17 columns stays well under
 * Postgres's 65535 bound parameters.
 */
const INSERT_CHUNK_ROWS = 500

/**
 * A transaction no transfer group holds yet, with what matching needs of its account.
 */
export type TransferCandidate = {
  id: string
  accountId: string
  postedOn: string
  merchant: string
  amountMinor: number
  direction: FinanceTransactionDirection
  flags: FinanceTransactionFlag[]
  accountKind: FinanceAccountKind
  paysFromAccountId: string | null
}

/**
 * What categorising needs of a transaction.
 */
export type CategorisationRow = Pick<
  FinanceTransaction,
  'id' | 'merchant' | 'description' | 'flags' | 'direction' | 'categoryId' | 'categorySource'
>

/**
 * The most ids one query carries.
 */
const ID_CHUNK = 1000

/**
 * The filters of the transaction list.
 */
export interface TransactionFilters {
  accountId: string | undefined
  memberId?: string | undefined
  categoryId?: string | undefined
  /**
   * True for rows with no category, false for rows with one.
   */
  uncategorised?: boolean | undefined
  /**
   * Rows carrying any of these flags.
   */
  flags?: FinanceTransactionFlag[] | undefined
  /**
   * The first posting date, inclusive, as `YYYY-MM-DD`.
   */
  from?: string | undefined
  /**
   * The last posting date, inclusive, as `YYYY-MM-DD`.
   */
  to?: string | undefined
}

/**
 * A posting-date sort column. The cursor carries the `YYYY-MM-DD` text that
 * the date column reads as, cast back with `::date` for the seek; cursors are
 * signed, so only a date this list handed out comes back.
 * @param direction - The column's direction.
 * @returns The column.
 */
function postedSort(direction: SortDirection): SortDef {
  return {
    expression: transaction.postedOn,
    direction,
    key: 'sortPosted',
    value: z.iso.date(),
    bind: (value) => sql`${value}::date`,
  }
}

/**
 * The condition for rows with no category (true) or with one (false).
 * @param uncategorised - The filter, or undefined for both.
 * @returns The condition, or undefined for no filter.
 */
function categoryPresence(uncategorised: boolean | undefined) {
  if (uncategorised === undefined) return
  return uncategorised ? isNull(transaction.categoryId) : isNotNull(transaction.categoryId)
}

/**
 * Whether the row's account is live: a soft-deleted account's rows leave the list.
 * @param tenantId - The household.
 * @returns The condition.
 */
function inLiveAccount(tenantId: string) {
  const account = financeAccountModel
  return sql`exists (
    select 1 from ${account}
    where ${account.tenantId} = ${tenantId}
      and ${account.id} = ${transaction.accountId}
      and ${account.deletedAt} is null
  )`
}

/**
 * The household's transactions on live accounts, newest posting date first by
 * default. Search reads the description.
 * @param tenantId - The household.
 * @param search - The parsed search, or undefined.
 * @param filters - The list's filters.
 * @returns The list definition.
 */
export function transactionList(
  tenantId: string,
  search: string | undefined,
  filters: TransactionFilters
) {
  return defineList({
    name: 'finance-transactions',
    base: (executor, seek) =>
      executor
        .select({ id: transaction.id, transaction, sortPosted: transaction.postedOn })
        .from(transaction)
        .where(
          and(
            eq(transaction.tenantId, tenantId),
            inLiveAccount(tenantId),
            filters.accountId === undefined
              ? undefined
              : eq(transaction.accountId, filters.accountId),
            filters.memberId === undefined ? undefined : eq(transaction.memberId, filters.memberId),
            filters.categoryId === undefined
              ? undefined
              : eq(transaction.categoryId, filters.categoryId),
            categoryPresence(filters.uncategorised),
            filters.flags === undefined
              ? undefined
              : sql`${transaction.flags} && ${flagArray(filters.flags)}`,
            filters.from === undefined ? undefined : gte(transaction.postedOn, filters.from),
            filters.to === undefined ? undefined : lte(transaction.postedOn, filters.to),
            searchCondition(search, [sql`lower(${transaction.description})`]),
            seek
          )
        )
        .$dynamic(),
    id: transaction.id,
    sorts: {
      '-posted': [postedSort('desc')],
      posted: [postedSort('asc')],
    },
    bound: { tenantId },
    toItem: (row): FinanceTransaction => row.transaction,
  })
}

/**
 * Query access to `finance_transactions`.
 */
export class FinanceTransactionRepository {
  /**
   * One page of the household's transactions.
   * @param tenantId - The household.
   * @param params - The parsed list params.
   * @param filters - The account filter.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The page.
   */
  async list(
    tenantId: string,
    params: ListParams,
    filters: TransactionFilters,
    executor: DbExecutor = db
  ): Promise<ListPage<FinanceTransaction>> {
    return listPage(executor, transactionList(tenantId, params.search, filters), params)
  }

  /**
   * One transaction of the household.
   * @param tenantId - The household.
   * @param id - The transaction.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the household has no such transaction.
   */
  async findById(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceTransaction | undefined> {
    const [row] = await executor
      .select()
      .from(transaction)
      .where(and(eq(transaction.tenantId, tenantId), eq(transaction.id, id)))
    return row
  }

  /**
   * Record a person's edit of a transaction's person or note.
   * @param tenantId - The household.
   * @param id - The transaction.
   * @param changes - The columns to set; a null clears one.
   * @param changes.memberId - The person, or null for none.
   * @param changes.note - The note, or null for none.
   * @param userId - The person editing.
   * @param executor - The transaction.
   * @returns The row, or undefined when the household has no such transaction.
   */
  async updateEdit(
    tenantId: string,
    id: string,
    changes: { memberId?: string | null; note?: string | null },
    userId: string,
    executor: DbExecutor
  ): Promise<FinanceTransaction | undefined> {
    const [row] = await executor
      .update(transaction)
      .set({ ...changes, updatedByUserId: userId, updatedAt: sql`now()` })
      .where(and(eq(transaction.tenantId, tenantId), eq(transaction.id, id)))
      .returning()
    return row
  }

  /**
   * Say a line is not a transfer: it leaves its group, loses the `transfer`
   * and `card_payment` flags, and matching skips it from then on. The other
   * rows of its group are released as `clearOrphanedGroups` releases a
   * survivor (a card's bill-payment credit keeps `transfer`, never being
   * income) and may pair again with their real match. Categories are left to
   * the next categorising pass.
   * @param tenantId - The household.
   * @param id - The line.
   * @param groupId - Its transfer group, or null.
   * @param userId - The person editing.
   * @param executor - The transaction, holding the matching lock.
   * @returns The ids of the rows changed, the line first.
   */
  async markNotTransfer(
    tenantId: string,
    id: string,
    groupId: string | null,
    userId: string,
    executor: DbExecutor
  ): Promise<string[]> {
    await executor.execute(sql`
      update finance_transactions
      set transfer_group_id = null,
          not_transfer = true,
          flags = array_remove(array_remove(flags, 'transfer'), 'card_payment'),
          updated_by_user_id = ${userId},
          updated_at = now()
      where tenant_id = ${tenantId} and id = ${id}`)
    if (groupId === null) return [id]
    const partners = await executor.execute<{ id: string }>(sql`
      update finance_transactions t
      set transfer_group_id = null,
          flags = case
            when t.direction = 'credit'
              and replace(t.merchant, ' ', '') like any(${billCreditLikes()})
              and exists (
                select 1 from finance_accounts ca
                where ca.tenant_id = t.tenant_id and ca.id = t.account_id and ca.kind = 'credit_card'
              )
              then array_remove(t.flags, 'card_payment')
            else array_remove(array_remove(t.flags, 'transfer'), 'card_payment')
          end,
          updated_at = now()
      where t.tenant_id = ${tenantId} and t.transfer_group_id = ${groupId} and t.id <> ${id}
      returning t.id`)
    return [id, ...partners.map((row) => row.id)]
  }

  /**
   * The rows categorising may decide: every one of the household whose
   * category a person did not set, or just those of `ids`.
   * @param tenantId - The household.
   * @param ids - The rows to read, or undefined for all.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows.
   */
  async listForCategorising(
    tenantId: string,
    ids: string[] | undefined,
    executor: DbExecutor = db
  ): Promise<CategorisationRow[]> {
    const select = {
      id: transaction.id,
      merchant: transaction.merchant,
      description: transaction.description,
      flags: transaction.flags,
      direction: transaction.direction,
      categoryId: transaction.categoryId,
      categorySource: transaction.categorySource,
    }
    const notUser = or(isNull(transaction.categorySource), ne(transaction.categorySource, 'user'))
    if (ids === undefined) {
      return executor
        .select(select)
        .from(transaction)
        .where(and(eq(transaction.tenantId, tenantId), notUser))
    }
    const rows: CategorisationRow[] = []
    for (let start = 0; start < ids.length; start += ID_CHUNK) {
      const chunk = ids.slice(start, start + ID_CHUNK)
      const found = await executor
        .select(select)
        .from(transaction)
        .where(and(eq(transaction.tenantId, tenantId), inArray(transaction.id, chunk), notUser))
      rows.push(...found)
    }
    return rows
  }

  /**
   * Set or clear the category of rows, leaving any row a person categorised.
   * @param tenantId - The household.
   * @param ids - The rows.
   * @param change - The category (null clears it) and who chose it.
   * @param change.categoryId - The category, or null.
   * @param change.source - `rule` or `ai`; null with a null category.
   * @param change.onlyUncategorised - Skip a row that has a category by now.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns How many rows changed.
   */
  async applyCategory(
    tenantId: string,
    ids: string[],
    change: {
      categoryId: string | null
      source: Exclude<FinanceCategorySource, 'user'> | null
      onlyUncategorised?: boolean
    },
    executor: DbExecutor = db
  ): Promise<number> {
    let changed = 0
    for (let start = 0; start < ids.length; start += ID_CHUNK) {
      const chunk = ids.slice(start, start + ID_CHUNK)
      const notUser = or(isNull(transaction.categorySource), ne(transaction.categorySource, 'user'))
      const uncategorised =
        change.onlyUncategorised === true ? isNull(transaction.categoryId) : undefined
      const rows = await executor
        .update(transaction)
        .set({
          categoryId: change.categoryId,
          categorySource: change.source,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(transaction.tenantId, tenantId),
            inArray(transaction.id, chunk),
            notUser,
            uncategorised
          )
        )
        .returning({ id: transaction.id })
      changed += rows.length
    }
    return changed
  }

  /**
   * Record a person's category for a transaction.
   * @param tenantId - The household.
   * @param id - The transaction.
   * @param categoryId - The category.
   * @param userId - The person.
   * @param executor - The transaction.
   * @returns The row, or undefined when the household has no such transaction.
   */
  async setUserCategory(
    tenantId: string,
    id: string,
    categoryId: string,
    userId: string,
    executor: DbExecutor
  ): Promise<FinanceTransaction | undefined> {
    const [row] = await executor
      .update(transaction)
      .set({
        categoryId,
        categorySource: 'user',
        updatedByUserId: userId,
        updatedAt: sql`now()`,
      })
      .where(and(eq(transaction.tenantId, tenantId), eq(transaction.id, id)))
      .returning()
    return row
  }

  /**
   * Insert the lines the account does not hold yet: a line whose fingerprint
   * the account already has is skipped (`ON CONFLICT DO NOTHING`).
   * @param rows - The lines, all of one household.
   * @param executor - Where to run the query; the import's transaction.
   * @returns The ids of the rows inserted, in insert order.
   */
  async insertNew(rows: NewFinanceTransaction[], executor: DbExecutor = db): Promise<string[]> {
    const ids: string[] = []
    for (let start = 0; start < rows.length; start += INSERT_CHUNK_ROWS) {
      const inserted = await executor
        .insert(transaction)
        .values(rows.slice(start, start + INSERT_CHUNK_ROWS))
        .onConflictDoNothing({
          target: [transaction.tenantId, transaction.accountId, transaction.fingerprint],
        })
        .returning({ id: transaction.id })
      ids.push(...inserted.map((row) => row.id))
    }
    return ids
  }

  /**
   * Hand a statement's lines to another stored statement (`imported` or
   * `needs_review`) of the same account whose period covers the line's date:
   * the covering statement with the longest period, then the earliest
   * uploaded. A line no other statement covers keeps its statement.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param statementId - The statement whose lines move.
   * @param executor - The delete's transaction.
   * @returns How many lines moved.
   */
  async reassignCovered(
    tenantId: string,
    accountId: string,
    statementId: string,
    executor: DbExecutor = db
  ): Promise<number> {
    const rows = await executor.execute<{ id: string }>(sql`
      with cover as (
        select
          t.id as transaction_id,
          (
            select s.id
            from finance_statements s
            where s.tenant_id = ${tenantId}
              and s.account_id = ${accountId}
              and s.id <> ${statementId}
              and s.status in ('imported', 'needs_review')
              and s.period_start <= t.posted_on
              and s.period_end >= t.posted_on
            order by s.period_end - s.period_start desc, s.created_at, s.id
            limit 1
          ) as statement_id
        from finance_transactions t
        where t.tenant_id = ${tenantId} and t.statement_id = ${statementId}
      )
      update finance_transactions t
      set statement_id = cover.statement_id, updated_at = now()
      from cover
      where t.tenant_id = ${tenantId}
        and t.id = cover.transaction_id
        and cover.statement_id is not null
      returning t.id`)
    return rows.length
  }

  /**
   * A statement's transactions, in posting order.
   * @param tenantId - The household.
   * @param statementId - The statement.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows.
   */
  async listByStatement(
    tenantId: string,
    statementId: string,
    executor: DbExecutor = db
  ): Promise<FinanceTransaction[]> {
    return executor
      .select()
      .from(transaction)
      .where(and(eq(transaction.tenantId, tenantId), eq(transaction.statementId, statementId)))
      .orderBy(transaction.postedOn, transaction.id)
  }

  /**
   * Unlink every transfer group left with fewer than two rows of live
   * accounts (its partner was deleted with a statement, or its account was
   * soft-deleted) and take `transfer` and `card_payment` off those
   * rows; the next matching pass decides again. A card's bill-payment credit
   * (`CARD_BILL_CREDIT_PATTERNS`) keeps `transfer`: it is a payment whether
   * or not its debit is known.
   * @param tenantId - The household.
   * @param executor - The matching transaction.
   * @returns The ids of the rows unlinked.
   */
  async clearOrphanedGroups(tenantId: string, executor: DbExecutor): Promise<string[]> {
    const rows = await executor.execute<{ id: string }>(sql`
      update finance_transactions t
      set transfer_group_id = null,
          flags = case
            when t.direction = 'credit'
              and replace(t.merchant, ' ', '') like any(${billCreditLikes()})
              and exists (
                select 1 from finance_accounts ca
                where ca.tenant_id = t.tenant_id and ca.id = t.account_id and ca.kind = 'credit_card'
              )
              then array_remove(t.flags, 'card_payment')
            else array_remove(array_remove(t.flags, 'transfer'), 'card_payment')
          end,
          updated_at = now()
      where t.tenant_id = ${tenantId}
        and t.transfer_group_id is not null
        and (
          select count(*)
          from finance_transactions o
          join finance_accounts oa on oa.id = o.account_id and oa.tenant_id = o.tenant_id
          where o.tenant_id = ${tenantId}
            and o.transfer_group_id = t.transfer_group_id
            and oa.deleted_at is null
        ) < 2
      returning t.id`)
    return rows.map((row) => row.id)
  }

  /**
   * The rows in no transfer group that can take part in a match, leaving out
   * interest, fees and the lines a person said are not transfers: every one
   * when `seedIds` is undefined, else the seeds and the rows of the same
   * amount within `maxDays` of one of them. Each comes with its account's
   * kind and the savings account a card pays from.
   * @param tenantId - The household.
   * @param seedIds - The rows just stored, or undefined for all.
   * @param maxDays - The window around a seed.
   * @param executor - The matching transaction.
   * @returns The candidates.
   */
  async listUnmatchedCandidates(
    tenantId: string,
    seedIds: string[] | undefined,
    maxDays: number,
    executor: DbExecutor
  ): Promise<TransferCandidate[]> {
    const near =
      seedIds === undefined
        ? sql``
        : sql`and (
            t.id in (${sql.join(
              seedIds.map((id) => sql`${id}`),
              sql`, `
            )})
            or exists (
              select 1 from finance_transactions s
              where s.tenant_id = ${tenantId}
                and s.id in (${sql.join(
                  seedIds.map((id) => sql`${id}`),
                  sql`, `
                )})
                and s.amount_minor = t.amount_minor
                and abs(s.posted_on - t.posted_on) <= ${maxDays}
            )
          )`
    if (seedIds?.length === 0) return []
    const rows = await executor.execute<TransferCandidate>(sql`
      select t.id,
             t.account_id as "accountId",
             t.posted_on::text as "postedOn",
             t.merchant,
             t.amount_minor::float8 as "amountMinor",
             t.direction,
             t.flags,
             a.kind as "accountKind",
             a.pays_from_account_id as "paysFromAccountId"
      from finance_transactions t
      join finance_accounts a on a.id = t.account_id and a.tenant_id = t.tenant_id
      where t.tenant_id = ${tenantId} and t.transfer_group_id is null and a.deleted_at is null
        and not t.not_transfer
        and not (t.flags && array['interest', 'fee']::text[]) ${near}
      order by t.posted_on, t.id`)
    return [...rows]
  }

  /**
   * Put rows in one transfer group, adding the flags to each.
   * @param tenantId - The household.
   * @param rowIds - The rows; only those still in no group change.
   * @param groupId - The group.
   * @param flags - The flags to add.
   * @param executor - The matching transaction.
   * @returns How many rows were linked.
   */
  async link(
    tenantId: string,
    rowIds: string[],
    groupId: string,
    flags: FinanceTransactionFlag[],
    executor: DbExecutor
  ): Promise<number> {
    const rows = await executor
      .update(transaction)
      .set({
        transferGroupId: groupId,
        flags: sql`(select array(select distinct f from unnest(${transaction.flags} || ${flagArray(flags)}) f))`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(transaction.tenantId, tenantId),
          inArray(transaction.id, rowIds),
          isNull(transaction.transferGroupId),
          eq(transaction.notTransfer, false)
        )
      )
      .returning({ id: transaction.id })
    return rows.length
  }

  /**
   * Add flags to rows without grouping them, never to a line a person said
   * is not a transfer.
   * @param tenantId - The household.
   * @param rowIds - The rows.
   * @param flags - The flags to add.
   * @param executor - The matching transaction.
   */
  async addFlags(
    tenantId: string,
    rowIds: string[],
    flags: FinanceTransactionFlag[],
    executor: DbExecutor
  ): Promise<void> {
    if (rowIds.length === 0) return
    await executor
      .update(transaction)
      .set({
        flags: sql`(select array(select distinct f from unnest(${transaction.flags} || ${flagArray(flags)}) f))`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(transaction.tenantId, tenantId),
          inArray(transaction.id, rowIds),
          eq(transaction.notTransfer, false)
        )
      )
  }

  /**
   * Take the household's matching lock, held to the end of the transaction,
   * so two matching passes never link one row into two groups.
   * @param tenantId - The household.
   * @param executor - The matching transaction.
   */
  async lockMatching(tenantId: string, executor: DbExecutor): Promise<void> {
    await executor.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`finance-transfer-matching:${tenantId}`}, 0))`
    )
  }
}

/**
 * The `LIKE` patterns of a card's bill-payment credit, matched against the
 * merchant with its spaces removed, as transfer matching reads it.
 * @returns The SQL text array.
 */
function billCreditLikes() {
  return sql`array[${sql.join(
    CARD_BILL_CREDIT_PATTERNS.map((pattern) => sql`${`%${pattern}%`}`),
    sql`, `
  )}]::text[]`
}

/**
 * A flag list as a text array literal.
 * @param flags - The flags.
 * @returns The SQL value.
 */
function flagArray(flags: FinanceTransactionFlag[]) {
  return sql`array[${sql.join(
    flags.map((flag) => sql`${flag}`),
    sql`, `
  )}]::text[]`
}
