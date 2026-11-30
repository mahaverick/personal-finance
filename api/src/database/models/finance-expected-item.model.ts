/**
 * @file The `finance_expected_items` table: a money movement the household
 * expects on a savings account, once or on a schedule (salary in, rent, an
 * EMI, an insurance renewal). A person adds one, or detection suggests one
 * for a person to confirm or dismiss; only confirmed items count in the
 * forecast. An item is soft-deleted.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import { bigint, check, date, index, jsonb, pgTable, timestamp, varchar } from 'drizzle-orm/pg-core'
import {
  EXPECTED_ITEM_DIRECTIONS,
  EXPECTED_ITEM_MERCHANT_MAX_LENGTH,
  EXPECTED_ITEM_NAME_MAX_LENGTH,
  EXPECTED_ITEM_SOURCES,
  EXPECTED_ITEM_STATUSES,
  type ExpectedItemDirection,
  type ExpectedItemSource,
  type ExpectedItemStatus,
} from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import { financeCategoryModel } from '@/database/models/finance-category.model'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'
import type { ExpectedItemSchedule } from '@/utilities/finance-schedule.utilities'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_expected_items` table.
 */
export const financeExpectedItemModel = pgTable(
  'finance_expected_items',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    accountId: varchar('account_id', { length: 36 })
      .notNull()
      .references(() => financeAccountModel.id),
    name: varchar('name', { length: EXPECTED_ITEM_NAME_MAX_LENGTH }).notNull(),
    direction: varchar('direction', { length: 8 }).$type<ExpectedItemDirection>().notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    schedule: jsonb('schedule').$type<ExpectedItemSchedule>().notNull(),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }),
    categoryId: varchar('category_id', { length: 36 }).references(() => financeCategoryModel.id),
    matchMerchant: varchar('match_merchant', { length: EXPECTED_ITEM_MERCHANT_MAX_LENGTH }),
    source: varchar('source', { length: 8 }).$type<ExpectedItemSource>().notNull(),
    status: varchar('status', { length: 9 }).$type<ExpectedItemStatus>().notNull(),
    createdByUserId: varchar('created_by_user_id', { length: 36 }).references(() => userModel.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    // A household's items by status, and an account's.
    index('finance_expected_items_tenant_status_idx').on(table.tenantId, table.status),
    index('finance_expected_items_tenant_account_idx').on(table.tenantId, table.accountId),
    check('finance_expected_items_amount_check', sql`${table.amountMinor} > 0`),
    check(
      'finance_expected_items_period_check',
      sql`${table.endsOn} is null or ${table.endsOn} >= ${table.startsOn}`
    ),
    check(
      'finance_expected_items_direction_check',
      sql`${table.direction} in (${sql.raw(sqlValueList(EXPECTED_ITEM_DIRECTIONS))})`
    ),
    check(
      'finance_expected_items_source_check',
      sql`${table.source} in (${sql.raw(sqlValueList(EXPECTED_ITEM_SOURCES))})`
    ),
    check(
      'finance_expected_items_status_check',
      sql`${table.status} in (${sql.raw(sqlValueList(EXPECTED_ITEM_STATUSES))})`
    ),
  ]
)

/**
 * A finance_expected_items row as read from the database.
 */
export type FinanceExpectedItem = InferSelectModel<typeof financeExpectedItemModel>

/**
 * A finance_expected_items row as written to the database.
 */
export type NewFinanceExpectedItem = InferInsertModel<typeof financeExpectedItemModel>
