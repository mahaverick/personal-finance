/**
 * @file The `finance_categories` table: the household's categories, seeded on
 * first finance access and referenced by transactions and rules.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  pgTable,
  timestamp,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import {
  FINANCE_CATEGORY_KINDS,
  FINANCE_NAME_MAX_LENGTH,
  type FinanceCategoryKind,
} from '@/constants/finance.constants'
import { tenantModel } from '@/database/models/tenant.model'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_categories` table. A system category is one the seed made.
 */
export const financeCategoryModel = pgTable(
  'finance_categories',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: FINANCE_NAME_MAX_LENGTH }).notNull(),
    /**
     * The category this one sits under; null for a top-level category.
     */
    parentId: varchar('parent_id', { length: 36 }).references(
      (): AnyPgColumn => financeCategoryModel.id
    ),
    kind: varchar('kind', { length: 8 }).$type<FinanceCategoryKind>().notNull(),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One category per name in a household; the seed's insert relies on it.
    uniqueIndex('finance_categories_tenant_name_unique').on(table.tenantId, table.name),
    // A category's children, which the parent's foreign key checks.
    index('finance_categories_tenant_parent_idx').on(table.tenantId, table.parentId),
    check(
      'finance_categories_kind_check',
      sql`${table.kind} in (${sql.raw(sqlValueList(FINANCE_CATEGORY_KINDS))})`
    ),
  ]
)

/**
 * A finance_categories row as read from the database.
 */
export type FinanceCategory = InferSelectModel<typeof financeCategoryModel>

/**
 * A finance_categories row as written to the database.
 */
export type NewFinanceCategory = InferInsertModel<typeof financeCategoryModel>
