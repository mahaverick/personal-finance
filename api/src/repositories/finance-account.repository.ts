/**
 * @file Query access to `finance_accounts`. It does not extend
 * `BaseRepository`: that class's lookups do not take a tenant, and every
 * query here must. A soft-deleted account is invisible to every method.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { ACCOUNT_EXISTS_CODE, ACCOUNT_EXISTS_MESSAGE } from '@/constants/finance.constants'
import {
  financeAccountModel,
  type FinanceAccount,
  type NewFinanceAccount,
} from '@/database/models/finance-account.model'
import { HttpError } from '@/errors/http-error'
import { isUniqueViolation } from '@/errors/postgres-errors'
import { db, type DbExecutor, type DbTransaction } from '@/services/database.service'

/**
 * The columns an account update may change.
 */
export type FinanceAccountChanges = Partial<
  Pick<
    FinanceAccount,
    'statementFormat' | 'name' | 'ownerMemberId' | 'paysFromAccountId' | 'passwordSealed'
  >
>

/**
 * The live rows of a tenant: the condition every query starts from.
 * @param tenantId - The tenant.
 * @returns The condition.
 */
function liveIn(tenantId: string) {
  return and(eq(financeAccountModel.tenantId, tenantId), isNull(financeAccountModel.deletedAt))
}

/**
 * Query access to `finance_accounts`.
 */
export class FinanceAccountRepository {
  /**
   * Every live account of a tenant.
   * @param tenantId - The tenant.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows, oldest first.
   */
  async listLive(tenantId: string, executor: DbExecutor = db): Promise<FinanceAccount[]> {
    return executor
      .select()
      .from(financeAccountModel)
      .where(liveIn(tenantId))
      .orderBy(asc(financeAccountModel.createdAt), asc(financeAccountModel.id))
  }

  /**
   * One live account of a tenant.
   * @param tenantId - The tenant.
   * @param id - The account's id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the tenant has no such live account.
   */
  async findLive(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceAccount | undefined> {
    const [row] = await executor
      .select()
      .from(financeAccountModel)
      .where(and(liveIn(tenantId), eq(financeAccountModel.id, id)))
    return row
  }

  /**
   * One account of a tenant, live or removed: a statement keeps naming its
   * account after the account is soft-deleted.
   * @param tenantId - The tenant.
   * @param id - The account's id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the tenant never had such an account.
   */
  async findIncludingDeleted(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceAccount | undefined> {
    const [row] = await executor
      .select()
      .from(financeAccountModel)
      .where(and(eq(financeAccountModel.tenantId, tenantId), eq(financeAccountModel.id, id)))
    return row
  }

  /**
   * Lock one account of a tenant, live or removed, for the rest of the
   * transaction: a statement delete takes it, so it serialises with imports.
   * @param tenantId - The tenant.
   * @param id - The account's id.
   * @param executor - The transaction to hold the lock in.
   * @returns The locked row, or undefined when the tenant never had such an account.
   */
  async lockIncludingDeleted(
    tenantId: string,
    id: string,
    executor: DbTransaction
  ): Promise<FinanceAccount | undefined> {
    const [row] = await executor
      .select()
      .from(financeAccountModel)
      .where(and(eq(financeAccountModel.tenantId, tenantId), eq(financeAccountModel.id, id)))
      .for('no key update')
    return row
  }

  /**
   * Lock one live account of a tenant for the rest of the transaction.
   * @param tenantId - The tenant.
   * @param id - The account's id.
   * @param executor - The transaction to hold the lock in.
   * @returns The locked row, or undefined when the tenant has no such live account.
   */
  async lockLive(
    tenantId: string,
    id: string,
    executor: DbTransaction
  ): Promise<FinanceAccount | undefined> {
    const [row] = await executor
      .select()
      .from(financeAccountModel)
      .where(and(liveIn(tenantId), eq(financeAccountModel.id, id)))
      .for('no key update')
    return row
  }

  /**
   * Add an account.
   * @param values - The row.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The inserted row.
   * @throws {HttpError} 409 `ACCOUNT_EXISTS` when a live account has the same institution, kind and number.
   */
  async insert(values: NewFinanceAccount, executor: DbExecutor = db): Promise<FinanceAccount> {
    try {
      const [row] = await executor.insert(financeAccountModel).values(values).returning()
      if (!row) throw new Error('Insert returned no row.')
      return row
    } catch (error) {
      if (isUniqueViolation(error, 'finance_accounts_live_unique')) {
        throw new HttpError(ACCOUNT_EXISTS_MESSAGE, 409, ACCOUNT_EXISTS_CODE)
      }
      throw error
    }
  }

  /**
   * Change a live account's columns.
   * @param tenantId - The tenant.
   * @param id - The account's id.
   * @param values - The columns to change.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The updated row, or undefined when the tenant has no such live account.
   */
  async update(
    tenantId: string,
    id: string,
    values: FinanceAccountChanges,
    executor: DbExecutor = db
  ): Promise<FinanceAccount | undefined> {
    const [row] = await executor
      .update(financeAccountModel)
      .set({ ...values, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(financeAccountModel.id, id)))
      .returning()
    return row
  }

  /**
   * Soft-delete an account and detach the cards that paid from it.
   * @param tenantId - The tenant.
   * @param id - The account's id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when a live account was deleted.
   */
  async softDelete(tenantId: string, id: string, executor: DbExecutor = db): Promise<boolean> {
    const rows = await executor
      .update(financeAccountModel)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(liveIn(tenantId), eq(financeAccountModel.id, id)))
      .returning({ id: financeAccountModel.id })
    if (rows.length === 0) return false
    await executor
      .update(financeAccountModel)
      .set({ paysFromAccountId: null, updatedAt: sql`now()` })
      .where(
        and(
          eq(financeAccountModel.tenantId, tenantId),
          eq(financeAccountModel.paysFromAccountId, id)
        )
      )
    return true
  }

  /**
   * The sealed statement password of a live account.
   * @param tenantId - The tenant.
   * @param id - The account's id.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The sealed value; null when none is saved or the tenant has no such live account.
   */
  async findPasswordSealed(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<string | null> {
    const [row] = await executor
      .select({ passwordSealed: financeAccountModel.passwordSealed })
      .from(financeAccountModel)
      .where(and(liveIn(tenantId), eq(financeAccountModel.id, id)))
    return row?.passwordSealed ?? null
  }
}
