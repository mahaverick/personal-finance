/**
 * @file The `finance_holding_snapshots` table: what a broker account held on
 * one date, read from one uploaded holdings export. Every import keeps its
 * snapshot; the one flagged current is the latest upload for its account and
 * date. A snapshot goes with the statement row that produced it.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  boolean,
  date,
  index,
  jsonb,
  pgTable,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import { financeAccountModel } from '@/database/models/finance-account.model'
import { financeStatementModel } from '@/database/models/finance-statement.model'
import { tenantModel } from '@/database/models/tenant.model'

/**
 * The `finance_holding_snapshots` table. The account is only soft-deleted, so
 * its reference has no cascade; the statement's delete removes the snapshot.
 */
export const financeHoldingSnapshotModel = pgTable(
  'finance_holding_snapshots',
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
    /**
     * The upload this snapshot was read from: one snapshot per statement.
     */
    statementId: varchar('statement_id', { length: 36 })
      .notNull()
      .unique('finance_holding_snapshots_statement_unique')
      .references(() => financeStatementModel.id, { onDelete: 'cascade' }),
    /**
     * The date the export says the holdings are as of, never the upload date.
     */
    asOf: date('as_of', { mode: 'string' }).notNull(),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    /**
     * Whether this is the snapshot of its account and date that the views read.
     */
    isCurrent: boolean('is_current').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One current snapshot per account and date; `setCurrent` relies on it.
    uniqueIndex('finance_holding_snapshots_current_unique')
      .on(table.accountId, table.asOf)
      .where(sql`${table.isCurrent}`),
    // One account's snapshots by date, which the views read.
    index('finance_holding_snapshots_tenant_account_as_of_idx').on(
      table.tenantId,
      table.accountId,
      table.asOf
    ),
  ]
)

/**
 * A finance_holding_snapshots row as read from the database.
 */
export type FinanceHoldingSnapshot = InferSelectModel<typeof financeHoldingSnapshotModel>

/**
 * A finance_holding_snapshots row as written to the database.
 */
export type NewFinanceHoldingSnapshot = InferInsertModel<typeof financeHoldingSnapshotModel>
