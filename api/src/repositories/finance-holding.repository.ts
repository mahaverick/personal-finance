/**
 * @file Query access to `finance_holding_snapshots` and `finance_holdings`.
 * Every query takes the tenant, so no lookup can reach another household's
 * holdings. The views read only the current snapshot of a live broker
 * account; a soft-deleted account's snapshots stay stored and are never read.
 */
import { and, desc, eq, inArray, isNull, lte } from 'drizzle-orm'
import type { FinanceStatementStatus } from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import {
  financeHoldingSnapshotModel,
  type FinanceHoldingSnapshot,
  type NewFinanceHoldingSnapshot,
} from '@/database/models/finance-holding-snapshot.model'
import {
  financeHoldingModel,
  type FinanceHolding,
  type NewFinanceHolding,
} from '@/database/models/finance-holding.model'
import { financeStatementModel } from '@/database/models/finance-statement.model'
import { db, type DbExecutor, type DbTransaction } from '@/services/database.service'

const snapshot = financeHoldingSnapshotModel
const holding = financeHoldingModel
const account = financeAccountModel
const statement = financeStatementModel

/**
 * The most holdings one insert statement carries.
 */
const CHUNK = 500

/**
 * The statuses of an upload whose snapshot may be current: its rows were stored.
 */
const STORED_STATUSES: FinanceStatementStatus[] = ['imported', 'needs_review']

/**
 * A holding as the parser reads it, before it belongs to a snapshot.
 */
export type HoldingInput = Omit<NewFinanceHolding, 'id' | 'tenantId' | 'snapshotId'>

/**
 * A snapshot with what a view needs: its holdings, the account's owner and
 * how the upload's checks came out.
 */
export interface SnapshotWithHoldings {
  snapshot: FinanceHoldingSnapshot
  /**
   * The account's owner; null for a joint account.
   */
  ownerMemberId: string | null
  holdings: FinanceHolding[]
  statementStatus: FinanceStatementStatus
  reconciliation: Record<string, unknown> | null
}

/**
 * The filters of the current-snapshot read.
 */
export interface CurrentSnapshotFilters {
  /**
   * Read the latest snapshot on or before this date; the latest overall when absent.
   */
  asOf?: string
  /**
   * Only the accounts this member owns.
   */
  memberId?: string
}

/**
 * Query access to the holdings tables.
 */
export class FinanceHoldingRepository {
  /**
   * Store a snapshot and its holdings. The snapshot is not current until
   * `setCurrent` runs.
   * @param row - The snapshot.
   * @param holdings - Its holdings, in sheet order.
   * @param executor - The transaction to write in.
   * @returns The stored snapshot.
   */
  async insertSnapshot(
    row: NewFinanceHoldingSnapshot,
    holdings: HoldingInput[],
    executor: DbTransaction
  ): Promise<FinanceHoldingSnapshot> {
    const [inserted] = await executor
      .insert(snapshot)
      .values({ ...row, isCurrent: false })
      .returning()
    if (!inserted) throw new Error('The snapshot insert returned no row')
    for (let start = 0; start < holdings.length; start += CHUNK) {
      await executor.insert(holding).values(
        holdings.slice(start, start + CHUNK).map((input) => ({
          ...input,
          tenantId: inserted.tenantId,
          snapshotId: inserted.id,
        }))
      )
    }
    return inserted
  }

  /**
   * Make the latest upload's snapshot the current one of an account and date,
   * and clear the others. Latest is by the upload's `created_at`, not by when
   * it was imported, so a retried old file never wins. When no stored
   * snapshot is left, none is current.
   * @param accountId - The account.
   * @param asOf - The snapshot date.
   * @param executor - The transaction to write in.
   */
  async setCurrent(accountId: string, asOf: string, executor: DbTransaction): Promise<void> {
    // Clear first: the partial unique index allows one current row per account and date.
    await executor
      .update(snapshot)
      .set({ isCurrent: false })
      .where(and(eq(snapshot.accountId, accountId), eq(snapshot.asOf, asOf)))
    const [latest] = await executor
      .select({ id: snapshot.id })
      .from(snapshot)
      .innerJoin(statement, eq(statement.id, snapshot.statementId))
      .where(
        and(
          eq(snapshot.accountId, accountId),
          eq(snapshot.asOf, asOf),
          inArray(statement.status, STORED_STATUSES)
        )
      )
      .orderBy(desc(statement.createdAt), desc(statement.id))
      .limit(1)
    if (!latest) return
    await executor.update(snapshot).set({ isCurrent: true }).where(eq(snapshot.id, latest.id))
  }

  /**
   * The snapshot a statement produced, if it stored one.
   * @param tenantId - The household.
   * @param statementId - The statement.
   * @param executor - Where to run the query.
   * @returns The snapshot's account, date and current flag, or undefined.
   */
  async findByStatement(
    tenantId: string,
    statementId: string,
    executor: DbExecutor = db
  ): Promise<Pick<FinanceHoldingSnapshot, 'accountId' | 'asOf' | 'isCurrent'> | undefined> {
    const [row] = await executor
      .select({ accountId: snapshot.accountId, asOf: snapshot.asOf, isCurrent: snapshot.isCurrent })
      .from(snapshot)
      .where(and(eq(snapshot.tenantId, tenantId), eq(snapshot.statementId, statementId)))
    return row
  }

  /**
   * Which of these statements stored a snapshot that a later upload for the
   * same account and date replaced.
   * @param tenantId - The household.
   * @param statementIds - The statements to check.
   * @param executor - Where to run the query.
   * @returns The ids whose snapshot is not current.
   */
  async supersededStatementIds(
    tenantId: string,
    statementIds: string[],
    executor: DbExecutor = db
  ): Promise<Set<string>> {
    if (statementIds.length === 0) return new Set()
    const rows = await executor
      .select({ statementId: snapshot.statementId })
      .from(snapshot)
      .where(
        and(
          eq(snapshot.tenantId, tenantId),
          eq(snapshot.isCurrent, false),
          inArray(snapshot.statementId, statementIds)
        )
      )
    return new Set(rows.map((row) => row.statementId))
  }

  /**
   * The latest current snapshot of every live broker account, on or before
   * `asOf` when given, with its holdings.
   * @param tenantId - The household.
   * @param filters - The date and owner filters.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns One entry per account that has a snapshot, in account order.
   */
  async currentSnapshots(
    tenantId: string,
    filters: CurrentSnapshotFilters = {},
    executor: DbExecutor = db
  ): Promise<SnapshotWithHoldings[]> {
    const rows = await executor
      .selectDistinctOn([snapshot.accountId], {
        snapshot,
        ownerMemberId: account.ownerMemberId,
        statementStatus: statement.status,
        reconciliation: statement.reconciliation,
      })
      .from(snapshot)
      .innerJoin(account, eq(account.id, snapshot.accountId))
      .innerJoin(statement, eq(statement.id, snapshot.statementId))
      .where(
        and(
          eq(snapshot.tenantId, tenantId),
          eq(snapshot.isCurrent, true),
          eq(account.kind, 'broker'),
          isNull(account.deletedAt),
          filters.asOf === undefined ? undefined : lte(snapshot.asOf, filters.asOf),
          filters.memberId === undefined ? undefined : eq(account.ownerMemberId, filters.memberId)
        )
      )
      .orderBy(snapshot.accountId, desc(snapshot.asOf))
    if (rows.length === 0) return []
    const snapshotIds = rows.map((row) => row.snapshot.id)
    const holdings = await executor
      .select()
      .from(holding)
      .where(and(eq(holding.tenantId, tenantId), inArray(holding.snapshotId, snapshotIds)))
      .orderBy(holding.lineNo)
    return rows.map((row) => ({
      ...row,
      holdings: holdings.filter((found) => found.snapshotId === row.snapshot.id),
    }))
  }

  /**
   * The dates that have a current snapshot of a live broker account, newest
   * first.
   * @param tenantId - The household.
   * @param memberId - Only the accounts this member owns, when given.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The dates, as `YYYY-MM-DD`.
   */
  async snapshotDates(
    tenantId: string,
    memberId?: string,
    executor: DbExecutor = db
  ): Promise<string[]> {
    const rows = await executor
      .selectDistinct({ asOf: snapshot.asOf })
      .from(snapshot)
      .innerJoin(account, eq(account.id, snapshot.accountId))
      .where(
        and(
          eq(snapshot.tenantId, tenantId),
          eq(snapshot.isCurrent, true),
          eq(account.kind, 'broker'),
          isNull(account.deletedAt),
          memberId === undefined ? undefined : eq(account.ownerMemberId, memberId)
        )
      )
      .orderBy(desc(snapshot.asOf))
    return rows.map((row) => row.asOf)
  }
}
