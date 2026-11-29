/**
 * @file Query access to `finance_categories`. Every query takes the tenant,
 * so no lookup can reach another household's categories.
 */
import { and, asc, eq, sql } from 'drizzle-orm'
import {
  financeCategoryModel,
  type FinanceCategory,
  type NewFinanceCategory,
} from '@/database/models/finance-category.model'
import { db, type DbExecutor } from '@/services/database.service'

const category = financeCategoryModel

/**
 * Query access to `finance_categories`.
 */
export class FinanceCategoryRepository {
  /**
   * Whether the household has any category, which is whether it was seeded.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when it has one.
   */
  async hasAny(tenantId: string, executor: DbExecutor = db): Promise<boolean> {
    const rows = await executor
      .select({ id: category.id })
      .from(category)
      .where(eq(category.tenantId, tenantId))
      .limit(1)
    return rows.length > 0
  }

  /**
   * Take the household's seeding lock, held to the end of the transaction,
   * so two first requests at once seed it once.
   * @param tenantId - The household.
   * @param executor - The seeding transaction.
   */
  async lockSeeding(tenantId: string, executor: DbExecutor): Promise<void> {
    await executor.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`finance-seed:${tenantId}`}, 0))`
    )
  }

  /**
   * Insert categories, skipping a name the household already has.
   * @param rows - The categories, all of one household.
   * @param executor - The seeding transaction.
   * @returns The rows inserted.
   */
  async insertMany(rows: NewFinanceCategory[], executor: DbExecutor): Promise<FinanceCategory[]> {
    return executor
      .insert(category)
      .values(rows)
      .onConflictDoNothing({ target: [category.tenantId, category.name] })
      .returning()
  }

  /**
   * Insert one category, unless the household already has the name.
   * @param row - The category.
   * @param executor - The transaction.
   * @returns The row, or undefined when the name is taken.
   */
  async insertOne(
    row: NewFinanceCategory,
    executor: DbExecutor
  ): Promise<FinanceCategory | undefined> {
    const [inserted] = await executor
      .insert(category)
      .values(row)
      .onConflictDoNothing({ target: [category.tenantId, category.name] })
      .returning()
    return inserted
  }

  /**
   * Every category of the household, by name.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows.
   */
  async listByTenant(tenantId: string, executor: DbExecutor = db): Promise<FinanceCategory[]> {
    return executor
      .select()
      .from(category)
      .where(eq(category.tenantId, tenantId))
      .orderBy(asc(category.name))
  }

  /**
   * One category of the household.
   * @param tenantId - The household.
   * @param id - The category.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The row, or undefined when the household has no such category.
   */
  async findById(
    tenantId: string,
    id: string,
    executor: DbExecutor = db
  ): Promise<FinanceCategory | undefined> {
    const [row] = await executor
      .select()
      .from(category)
      .where(and(eq(category.tenantId, tenantId), eq(category.id, id)))
    return row
  }
}
