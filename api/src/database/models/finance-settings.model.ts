/**
 * @file The `finance_settings` table: a household's alert thresholds, one row
 * per household, created with the defaults the first time they are read. The
 * unusual-transaction alerts read the two amounts and the statement-overdue
 * alert reads the days; an edit changes the next evaluation only.
 */
import { sql, type InferSelectModel } from 'drizzle-orm'
import { bigint, check, integer, pgTable, timestamp, varchar } from 'drizzle-orm/pg-core'
import {
  FINANCE_SETTINGS_DEFAULTS,
  STATEMENT_OVERDUE_DAYS_MAX,
  STATEMENT_OVERDUE_DAYS_MIN,
} from '@/constants/finance.constants'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'

/**
 * The `finance_settings` table.
 */
export const financeSettingsModel = pgTable(
  'finance_settings',
  {
    tenantId: varchar('tenant_id', { length: 36 })
      .primaryKey()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    /**
     * A debit of at least this many paise is "larger than usual".
     */
    largeTransactionMinor: bigint('large_transaction_minor', { mode: 'number' })
      .notNull()
      .default(FINANCE_SETTINGS_DEFAULTS.largeTransactionMinor),
    /**
     * A debit to a merchant not seen in a year, of at least this many paise, is noticed.
     */
    newMerchantMinor: bigint('new_merchant_minor', { mode: 'number' })
      .notNull()
      .default(FINANCE_SETTINGS_DEFAULTS.newMerchantMinor),
    /**
     * Days after a non-card account's latest statement ends before it is overdue.
     */
    statementOverdueDays: integer('statement_overdue_days')
      .notNull()
      .default(FINANCE_SETTINGS_DEFAULTS.statementOverdueDays),
    updatedByUserId: varchar('updated_by_user_id', { length: 36 }).references(() => userModel.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('finance_settings_large_check', sql`${table.largeTransactionMinor} > 0`),
    check(
      'finance_settings_new_merchant_check',
      sql`${table.newMerchantMinor} > 0 and ${table.newMerchantMinor} <= ${table.largeTransactionMinor}`
    ),
    check(
      'finance_settings_overdue_days_check',
      sql`${table.statementOverdueDays} between ${sql.raw(String(STATEMENT_OVERDUE_DAYS_MIN))} and ${sql.raw(String(STATEMENT_OVERDUE_DAYS_MAX))}`
    ),
  ]
)

/**
 * A finance_settings row as read from the database.
 */
export type FinanceSettings = InferSelectModel<typeof financeSettingsModel>
