/**
 * @file Query access to `finance_rules`. Every query takes the tenant, so no
 * lookup can reach another household's rules.
 */
import { and, asc, desc, eq } from 'drizzle-orm'
import {
  financeRuleModel,
  type FinanceRule,
  type NewFinanceRule,
} from '@/database/models/finance-rule.model'
import { db, type DbExecutor } from '@/services/database.service'

const rule = financeRuleModel

/**
 * Query access to `finance_rules`.
 */
export class FinanceRuleRepository {
  /**
   * Insert rules, skipping a pattern the household already has.
   * @param rows - The rules, all of one household.
   * @param executor - The seeding transaction.
   */
  async insertMany(rows: NewFinanceRule[], executor: DbExecutor): Promise<void> {
    await executor
      .insert(rule)
      .values(rows)
      .onConflictDoNothing({ target: [rule.tenantId, rule.patternType, rule.pattern] })
  }

  /**
   * Save a rule, or when the household already has the pattern, point that
   * rule at the new category and make it the person's.
   * @param row - The rule.
   * @param executor - The transaction.
   * @returns The rule as stored.
   */
  async upsert(row: NewFinanceRule, executor: DbExecutor): Promise<FinanceRule> {
    const [saved] = await executor
      .insert(rule)
      .values(row)
      .onConflictDoUpdate({
        target: [rule.tenantId, rule.patternType, rule.pattern],
        set: {
          categoryId: row.categoryId,
          priority: row.priority,
          source: row.source,
          createdByUserId: row.createdByUserId ?? null,
          createdAt: new Date(),
        },
      })
      .returning()
    if (!saved) throw new Error('A rule upsert returned no row')
    return saved
  }

  /**
   * Delete one rule of the household.
   * @param tenantId - The household.
   * @param id - The rule.
   * @param executor - The transaction.
   * @returns The rule deleted, or undefined when the household has no such rule.
   */
  async deleteById(
    tenantId: string,
    id: string,
    executor: DbExecutor
  ): Promise<FinanceRule | undefined> {
    const [row] = await executor
      .delete(rule)
      .where(and(eq(rule.tenantId, tenantId), eq(rule.id, id)))
      .returning()
    return row
  }

  /**
   * The household's rules in the order they are tried: lowest priority
   * first, and among equals the newest.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rules.
   */
  async listInOrder(tenantId: string, executor: DbExecutor = db): Promise<FinanceRule[]> {
    return executor
      .select()
      .from(rule)
      .where(eq(rule.tenantId, tenantId))
      .orderBy(asc(rule.priority), desc(rule.createdAt), desc(rule.id))
  }
}
