/**
 * @file The `finance_budgets` table: a monthly spending limit on a spend
 * category (and its child categories), for the whole household or one person.
 * A budget is soft-deleted; the unique index covers live rows only.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  bigint,
  check,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import { financeCategoryModel } from '@/database/models/finance-category.model'
import { financeMemberModel } from '@/database/models/finance-member.model'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'

/**
 * The `finance_budgets` table.
 */
export const financeBudgetModel = pgTable(
  'finance_budgets',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    categoryId: varchar('category_id', { length: 36 })
      .notNull()
      .references(() => financeCategoryModel.id),
    /**
     * The person the budget limits; null for the whole household.
     */
    memberId: varchar('member_id', { length: 36 }).references(() => financeMemberModel.id),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    /**
     * The percentage of the amount at which the warning alert fires.
     */
    warnPct: integer('warn_pct').notNull().default(80),
    createdByUserId: varchar('created_by_user_id', { length: 36 }).references(() => userModel.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    // One live budget per category and person (or household); null members compare equal.
    uniqueIndex('finance_budgets_tenant_category_member_unique')
      .on(table.tenantId, table.categoryId, sql`coalesce(${table.memberId}, '')`)
      .where(sql`${table.deletedAt} is null`),
    check('finance_budgets_amount_check', sql`${table.amountMinor} > 0`),
    check('finance_budgets_warn_pct_check', sql`${table.warnPct} between 1 and 99`),
  ]
)

/**
 * A finance_budgets row as read from the database.
 */
export type FinanceBudget = InferSelectModel<typeof financeBudgetModel>

/**
 * A finance_budgets row as written to the database.
 */
export type NewFinanceBudget = InferInsertModel<typeof financeBudgetModel>
