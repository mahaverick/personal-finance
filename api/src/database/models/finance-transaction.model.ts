/**
 * @file The `finance_transactions` table: one line of an imported statement.
 * A row belongs to the statement that first imported it and goes with that
 * statement; the same line in an overlapping statement of the same account is
 * the same fingerprint, so it is stored once.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  bigint,
  boolean,
  char,
  check,
  date,
  index,
  pgTable,
  text,
  time,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import {
  FINANCE_CATEGORY_SOURCES,
  FINANCE_TRANSACTION_DIRECTIONS,
  FINANCE_TRANSACTION_FLAGS,
  type FinanceCategorySource,
  type FinanceTransactionDirection,
  type FinanceTransactionFlag,
} from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import { financeCategoryModel } from '@/database/models/finance-category.model'
import { financeMemberModel } from '@/database/models/finance-member.model'
import { financeStatementModel } from '@/database/models/finance-statement.model'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_transactions` table. Amounts are paise, always positive;
 * `direction` says which way the money moved.
 */
export const financeTransactionModel = pgTable(
  'finance_transactions',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    /**
     * The account is only soft-deleted, so this reference has no cascade.
     */
    accountId: varchar('account_id', { length: 36 })
      .notNull()
      .references(() => financeAccountModel.id),
    /**
     * The statement that imported the row; deleting the statement deletes it.
     */
    statementId: varchar('statement_id', { length: 36 })
      .notNull()
      .references(() => financeStatementModel.id, { onDelete: 'cascade' }),
    /**
     * Whose spending it is; null for a joint account's row.
     */
    memberId: varchar('member_id', { length: 36 }).references(() => financeMemberModel.id),
    postedOn: date('posted_on', { mode: 'string' }).notNull(),
    postedAt: time('posted_at'),
    description: text('description').notNull(),
    /**
     * The description uppercased, its spaces collapsed and its payment
     * references stripped, so one shop reads the same on every line.
     */
    merchant: text('merchant').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    direction: varchar('direction', { length: 6 }).$type<FinanceTransactionDirection>().notNull(),
    reference: text('reference'),
    /**
     * The running balance after the line, when the statement prints one.
     */
    balanceMinor: bigint('balance_minor', { mode: 'number' }),
    isInternational: boolean('is_international').notNull().default(false),
    /**
     * The SHA-256 of the line's identity, lowercase hex
     * (`transactionFingerprint`, statement-import.service.ts).
     */
    fingerprint: char('fingerprint', { length: 64 }).notNull(),
    flags: text('flags')
      .array()
      .$type<FinanceTransactionFlag[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * The other half of a transfer between the household's own accounts.
     */
    transferGroupId: varchar('transfer_group_id', { length: 36 }),
    /**
     * A person said this line is not a transfer: matching never pairs it or
     * flags it as one again.
     */
    notTransfer: boolean('not_transfer').notNull().default(false),
    /**
     * The category; null until a rule, the AI or a person sets one.
     */
    categoryId: varchar('category_id', { length: 36 }).references(() => financeCategoryModel.id),
    categorySource: varchar('category_source', { length: 8 }).$type<FinanceCategorySource>(),
    note: text('note'),
    /**
     * Who last edited the row by hand; null for an untouched import or once that user is purged.
     */
    updatedByUserId: varchar('updated_by_user_id', { length: 36 }).references(() => userModel.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One line of an account is stored once; the import's ON CONFLICT DO NOTHING relies on it.
    uniqueIndex('finance_transactions_account_fingerprint_unique').on(
      table.tenantId,
      table.accountId,
      table.fingerprint
    ),
    // The household's transactions by date, both ways.
    index('finance_transactions_tenant_posted_idx').on(table.tenantId, table.postedOn, table.id),
    // One account's transactions by date.
    index('finance_transactions_tenant_account_posted_idx').on(
      table.tenantId,
      table.accountId,
      table.postedOn,
      table.id
    ),
    // A category's rows, which its foreign key checks.
    index('finance_transactions_tenant_category_idx').on(table.tenantId, table.categoryId),
    // A statement's rows, which its delete cascades to.
    index('finance_transactions_tenant_statement_idx').on(table.tenantId, table.statementId),
    check('finance_transactions_amount_check', sql`${table.amountMinor} > 0`),
    check(
      'finance_transactions_direction_check',
      sql`${table.direction} in (${sql.raw(sqlValueList(FINANCE_TRANSACTION_DIRECTIONS))})`
    ),
    check(
      'finance_transactions_flags_check',
      sql`${table.flags} <@ array[${sql.raw(sqlValueList(FINANCE_TRANSACTION_FLAGS))}]::text[]`
    ),
    check(
      'finance_transactions_category_source_check',
      sql`${table.categorySource} is null or ${table.categorySource} in (${sql.raw(sqlValueList(FINANCE_CATEGORY_SOURCES))})`
    ),
    check('finance_transactions_fingerprint_check', sql`${table.fingerprint} ~ '^[0-9a-f]{64}$'`),
  ]
)

/**
 * A finance_transactions row as read from the database.
 */
export type FinanceTransaction = InferSelectModel<typeof financeTransactionModel>

/**
 * A finance_transactions row as written to the database.
 */
export type NewFinanceTransaction = InferInsertModel<typeof financeTransactionModel>
