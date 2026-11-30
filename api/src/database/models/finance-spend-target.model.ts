/**
 * @file The `finance_spend_targets` table: an amount to spend on one account
 * between two dates (a card's retention or fee-waiver criterion). A target is
 * soft-deleted. Lines in the excluded categories (and their children) do not
 * count towards it.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import { bigint, check, date, index, pgTable, text, timestamp, varchar } from 'drizzle-orm/pg-core'
import { FINANCE_NAME_MAX_LENGTH } from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'

/**
 * The `finance_spend_targets` table.
 */
export const financeSpendTargetModel = pgTable(
  'finance_spend_targets',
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
    name: varchar('name', { length: FINANCE_NAME_MAX_LENGTH }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    excludedCategoryIds: text('excluded_category_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdByUserId: varchar('created_by_user_id', { length: 36 }).references(() => userModel.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    // A household's targets, and an account's.
    index('finance_spend_targets_tenant_account_idx').on(table.tenantId, table.accountId),
    check('finance_spend_targets_amount_check', sql`${table.amountMinor} > 0`),
    check('finance_spend_targets_period_check', sql`${table.endsOn} > ${table.startsOn}`),
  ]
)

/**
 * A finance_spend_targets row as read from the database.
 */
export type FinanceSpendTarget = InferSelectModel<typeof financeSpendTargetModel>

/**
 * A finance_spend_targets row as written to the database.
 */
export type NewFinanceSpendTarget = InferInsertModel<typeof financeSpendTargetModel>
