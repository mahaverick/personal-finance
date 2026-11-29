/**
 * @file The `finance_ai_decisions` table: what the AI said about a merchant
 * for a household, so the same merchant is not sent again. A null category is
 * a refusal: the AI was unsure, named no category the household has, or left
 * the merchant out of its answer.
 */
import { sql, type InferSelectModel } from 'drizzle-orm'
import { index, pgTable, text, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core'
import { financeCategoryModel } from '@/database/models/finance-category.model'
import { tenantModel } from '@/database/models/tenant.model'

/**
 * The `finance_ai_decisions` table; one row per household and merchant.
 */
export const financeAiDecisionModel = pgTable(
  'finance_ai_decisions',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    merchant: text('merchant').notNull(),
    /**
     * The category chosen; null when the AI declined.
     */
    categoryId: varchar('category_id', { length: 36 }).references(() => financeCategoryModel.id),
    model: varchar('model', { length: 100 }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One decision per merchant; a new answer replaces it.
    uniqueIndex('finance_ai_decisions_tenant_merchant_unique').on(table.tenantId, table.merchant),
    // A category's decisions, which its foreign key checks.
    index('finance_ai_decisions_tenant_category_idx').on(table.tenantId, table.categoryId),
  ]
)

/**
 * A finance_ai_decisions row as read from the database.
 */
export type FinanceAiDecision = InferSelectModel<typeof financeAiDecisionModel>
