/**
 * @file Query access to `finance_statements`. It does not extend
 * `BaseRepository`: the table has no `deletedAt`, and every query takes the
 * tenant, so no lookup can reach another household's statement.
 */
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { FinanceStatementStatus } from '@/constants/finance.constants'
import {
  financeStatementModel,
  type FinanceStatement,
  type NewFinanceStatement,
} from '@/database/models/finance-statement.model'
import { db, type DbExecutor, type DbTransaction } from '@/services/database.service'
import {
  defineList,
  listPage,
  searchCondition,
  timestampKey,
  timestampSort,
  type ListPage,
  type ListParams,
} from '@/utilities/list-page.utilities'

const statement = financeStatementModel

/**
 * The filters of the statement list.
 */
export interface StatementFilters {
  accountId: string | undefined
  statuses: FinanceStatementStatus[] | undefined
}

/**
 * The columns a status change may set. `statusDetail: null` clears the detail.
 */
export type StatementStatusChanges = Pick<FinanceStatement, 'status'> &
  Partial<Pick<FinanceStatement, 'statusDetail'>>

/**
 * The columns an import writes: the status and what the parser found.
 */
export type StatementImportChanges = StatementStatusChanges &
  Partial<
    Pick<
      FinanceStatement,
      'periodStart' | 'periodEnd' | 'summary' | 'reconciliation' | 'parserFormat' | 'importedCount'
    >
  >

/**
 * The statuses of a statement waiting on, or held by, its import job.
 */
const PENDING_STATUSES: FinanceStatementStatus[] = ['queued', 'parsing']

/**
 * The statuses of a statement whose lines were stored, which a chain check compares.
 */
const STORED_STATUSES: FinanceStatementStatus[] = ['imported', 'needs_review']

/**
 * The household's statements, newest upload first by default. Search reads the
 * status detail. The page rows never carry the object key.
 * @param tenantId - The household.
 * @param search - The parsed search, or undefined.
 * @param filters - The account and status filters.
 * @returns The list definition.
 */
export function statementList(
  tenantId: string,
  search: string | undefined,
  filters: StatementFilters
) {
  return defineList({
    name: 'finance-statements',
    base: (executor, seek) =>
      executor
        .select({ id: statement.id, statement, sortCreated: timestampKey(statement.createdAt) })
        .from(statement)
        .where(
          and(
            eq(statement.tenantId, tenantId),
            filters.accountId === undefined
              ? undefined
              : eq(statement.accountId, filters.accountId),
            filters.statuses === undefined
              ? undefined
              : inArray(statement.status, filters.statuses),
            searchCondition(search, [sql`lower(coalesce(${statement.statusDetail}, ''))`]),
            seek
          )
        )
        .$dynamic(),
    id: statement.id,
    sorts: {
      '-created': [timestampSort(statement.createdAt, 'desc', 'sortCreated')],
      created: [timestampSort(statement.createdAt, 'asc', 'sortCreated')],
    },
    bound: { tenantId },
    toItem: (row): FinanceStatement => row.statement,
  })
}

/**
 * Query access to `finance_statements`.
 */
export class FinanceStatementRepository {
  /**
   * One page of the household's statements.
   * @param tenantId - The household.
   * @param params - The parsed list params.
   * @param filters - The account and status filters.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The page.
   */
  async list(
    tenantId: string,
    params: ListParams,
    filters: StatementFilters,
    executor: DbExecutor = db
  ): Promise<ListPage<FinanceStatement>> {
    return listPage(executor, statementList(tenantId, params.search, filters), params)
  }

  /**
   * A new id from Postgres, so the object key can name the row before it exists.
   * @param executor - Where to run the query.
   * @returns A uuidv7.
   */
  async newId(executor: DbExecutor = db): Promise<string> {
    const rows = await executor.execute<{ id: string }>(sql`select uuidv7()::text as id`)
    const [row] = rows
    if (!row) throw new Error('uuidv7() returned no row.')
    return row.id
  }

  /**
   * The household's statement with this id.
   * @param tenantId - The household.
   * @param id - The statement id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined.
   */
  async findById(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceStatement | undefined> {
    const [row] = await executor
      .select()
      .from(statement)
      .where(and(eq(statement.tenantId, tenantId), eq(statement.id, id)))
    return row
  }

  /**
   * Lock the household's statement with this id for the rest of the transaction.
   * @param tenantId - The household.
   * @param id - The statement id.
   * @param executor - The transaction.
   * @returns The row, or undefined.
   */
  async lockById(
    tenantId: string,
    id: string,
    executor: DbTransaction
  ): Promise<FinanceStatement | undefined> {
    const [row] = await executor
      .select()
      .from(statement)
      .where(and(eq(statement.tenantId, tenantId), eq(statement.id, id)))
      .for('no key update')
    return row
  }

  /**
   * The statement of an account that holds these bytes.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param fileSha256 - The SHA-256 of the PDF, lowercase hex.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined.
   */
  async findBySha(
    tenantId: string,
    accountId: string,
    fileSha256: string,
    executor: DbExecutor = db
  ): Promise<FinanceStatement | undefined> {
    const [row] = await executor
      .select()
      .from(statement)
      .where(
        and(
          eq(statement.tenantId, tenantId),
          eq(statement.accountId, accountId),
          eq(statement.fileSha256, fileSha256)
        )
      )
    return row
  }

  /**
   * Add a statement.
   * @param values - The row.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The inserted row.
   */
  async insert(values: NewFinanceStatement, executor: DbExecutor = db): Promise<FinanceStatement> {
    const [row] = await executor.insert(statement).values(values).returning()
    if (!row) throw new Error('Insert returned no row.')
    return row
  }

  /**
   * Set a statement's status, and its detail when given.
   * @param tenantId - The household.
   * @param id - The statement id.
   * @param changes - The new status, and the detail (null clears it).
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the household has no such statement.
   */
  async setStatus(
    tenantId: string,
    id: string,
    changes: StatementStatusChanges,
    executor: DbExecutor = db
  ): Promise<FinanceStatement | undefined> {
    const [row] = await executor
      .update(statement)
      .set({ ...changes, updatedAt: sql`now()` })
      .where(and(eq(statement.tenantId, tenantId), eq(statement.id, id)))
      .returning()
    return row
  }

  /**
   * Move a statement its job is about to read to `parsing`, only from
   * `queued` or `parsing` (a retried attempt).
   * @param tenantId - The household.
   * @param id - The statement id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the statement is gone or no longer waits on its job.
   */
  async claimForParsing(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceStatement | undefined> {
    const [row] = await executor
      .update(statement)
      .set({ status: 'parsing', statusDetail: null, updatedAt: sql`now()` })
      .where(
        and(
          eq(statement.tenantId, tenantId),
          eq(statement.id, id),
          inArray(statement.status, PENDING_STATUSES)
        )
      )
      .returning()
    return row
  }

  /**
   * Set a statement's status and detail only while it still waits on its job,
   * so a late failure never overwrites a finished import.
   * @param tenantId - The household.
   * @param id - The statement id.
   * @param changes - The new status and detail.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the statement is gone or finished.
   */
  async setStatusIfPending(
    tenantId: string,
    id: string,
    changes: StatementStatusChanges,
    executor: DbExecutor = db
  ): Promise<FinanceStatement | undefined> {
    const [row] = await executor
      .update(statement)
      .set({ ...changes, updatedAt: sql`now()` })
      .where(
        and(
          eq(statement.tenantId, tenantId),
          eq(statement.id, id),
          inArray(statement.status, PENDING_STATUSES)
        )
      )
      .returning()
    return row
  }

  /**
   * Write what an import found.
   * @param tenantId - The household.
   * @param id - The statement id.
   * @param changes - The status and the parsed period, summary, reconciliation, format and count.
   * @param executor - Where to run the query; the import's transaction.
   * @returns The updated row, or undefined when the household has no such statement.
   */
  async recordImport(
    tenantId: string,
    id: string,
    changes: StatementImportChanges,
    executor: DbExecutor = db
  ): Promise<FinanceStatement | undefined> {
    const [row] = await executor
      .update(statement)
      .set({ ...changes, updatedAt: sql`now()` })
      .where(and(eq(statement.tenantId, tenantId), eq(statement.id, id)))
      .returning()
    return row
  }

  /**
   * An account's statements whose lines were stored, with their period, in
   * period order: the neighbours a chain check compares.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param executor - Where to run the query; the import's transaction, holding the account lock.
   * @returns The rows.
   */
  async listStoredByPeriod(
    tenantId: string,
    accountId: string,
    executor: DbExecutor = db
  ): Promise<FinanceStatement[]> {
    return executor
      .select()
      .from(statement)
      .where(
        and(
          eq(statement.tenantId, tenantId),
          eq(statement.accountId, accountId),
          inArray(statement.status, STORED_STATUSES),
          isNotNull(statement.periodStart),
          isNotNull(statement.periodEnd)
        )
      )
      .orderBy(statement.periodStart, statement.periodEnd, statement.id)
  }

  /**
   * Delete a statement row.
   * @param tenantId - The household.
   * @param id - The statement id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when a row was deleted.
   */
  async delete(tenantId: string, id: string, executor: DbExecutor = db): Promise<boolean> {
    const rows = await executor
      .delete(statement)
      .where(and(eq(statement.tenantId, tenantId), eq(statement.id, id)))
      .returning({ id: statement.id })
    return rows.length > 0
  }
}
