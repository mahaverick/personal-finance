/**
 * @file Query access to `finance_ai_decisions`. Every query takes the
 * tenant, so no lookup can reach another household's decisions.
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  financeAiDecisionModel,
  type FinanceAiDecision,
} from '@/database/models/finance-ai-decision.model'
import { db, type DbExecutor } from '@/services/database.service'

const decision = financeAiDecisionModel

/**
 * The most values one statement carries.
 */
const CHUNK = 500

/**
 * What to remember about one merchant.
 */
export interface AiDecisionInput {
  merchant: string
  categoryId: string | null
}

/**
 * Query access to `finance_ai_decisions`.
 */
export class FinanceAiDecisionRepository {
  /**
   * The household's decisions for these merchants.
   * @param tenantId - The household.
   * @param merchants - The merchants.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The decisions, in no order.
   */
  async listByMerchants(
    tenantId: string,
    merchants: string[],
    executor: DbExecutor = db
  ): Promise<FinanceAiDecision[]> {
    const rows: FinanceAiDecision[] = []
    for (let start = 0; start < merchants.length; start += CHUNK) {
      const chunk = merchants.slice(start, start + CHUNK)
      const found = await executor
        .select()
        .from(decision)
        .where(and(eq(decision.tenantId, tenantId), inArray(decision.merchant, chunk)))
      rows.push(...found)
    }
    return rows
  }

  /**
   * Remember decisions, replacing an earlier one for the same merchant and
   * restarting its age.
   * @param tenantId - The household.
   * @param inputs - The decisions.
   * @param model - The model that answered.
   * @param executor - Where to run the query. Defaults to the pool.
   */
  async upsertMany(
    tenantId: string,
    inputs: AiDecisionInput[],
    model: string,
    executor: DbExecutor = db
  ): Promise<void> {
    for (let start = 0; start < inputs.length; start += CHUNK) {
      const rows = inputs.slice(start, start + CHUNK).map((input) => ({
        tenantId,
        merchant: input.merchant,
        categoryId: input.categoryId,
        model,
      }))
      await executor
        .insert(decision)
        .values(rows)
        .onConflictDoUpdate({
          target: [decision.tenantId, decision.merchant],
          set: {
            categoryId: sql`excluded.category_id`,
            model: sql`excluded.model`,
            decidedAt: sql`now()`,
          },
        })
    }
  }
}
