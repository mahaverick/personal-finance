/**
 * @file The `finance_rules` table: the household's merchant patterns, each
 * naming a category. A lower `priority` is tried first, so a person's rule
 * comes before a seed rule.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import {
  FINANCE_RULE_PATTERN_TYPES,
  FINANCE_RULE_SOURCES,
  type FinanceRulePatternType,
  type FinanceRuleSource,
} from '@/constants/finance.constants'
import { financeCategoryModel } from '@/database/models/finance-category.model'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_rules` table.
 */
export const financeRuleModel = pgTable(
  'finance_rules',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    pattern: text('pattern').notNull(),
    patternType: varchar('pattern_type', { length: 8 }).$type<FinanceRulePatternType>().notNull(),
    categoryId: varchar('category_id', { length: 36 })
      .notNull()
      .references(() => financeCategoryModel.id),
    priority: integer('priority').notNull(),
    /**
     * Who made the rule; null for a seed rule or once that user is purged.
     */
    createdByUserId: varchar('created_by_user_id', { length: 36 }).references(() => userModel.id, {
      onDelete: 'set null',
    }),
    source: varchar('source', { length: 8 }).$type<FinanceRuleSource>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One rule per pattern; saving the same pattern again changes its category.
    uniqueIndex('finance_rules_tenant_pattern_unique').on(
      table.tenantId,
      table.patternType,
      table.pattern
    ),
    // The household's rules in the order they are tried.
    index('finance_rules_tenant_priority_idx').on(table.tenantId, table.priority, table.createdAt),
    // The rules of a category, which its foreign key checks.
    index('finance_rules_tenant_category_idx').on(table.tenantId, table.categoryId),
    check(
      'finance_rules_pattern_type_check',
      sql`${table.patternType} in (${sql.raw(sqlValueList(FINANCE_RULE_PATTERN_TYPES))})`
    ),
    check(
      'finance_rules_source_check',
      sql`${table.source} in (${sql.raw(sqlValueList(FINANCE_RULE_SOURCES))})`
    ),
  ]
)

/**
 * A finance_rules row as read from the database.
 */
export type FinanceRule = InferSelectModel<typeof financeRuleModel>

/**
 * A finance_rules row as written to the database.
 */
export type NewFinanceRule = InferInsertModel<typeof financeRuleModel>
