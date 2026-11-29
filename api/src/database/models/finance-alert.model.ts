/**
 * @file The `finance_alerts` table: one card-bill alert a household was
 * sent, or is about to be. The row is the alert's dedupe (one per household
 * and `dedupeKey`, such as `interest:{statementId}`) and its outbox: it is
 * written before the notices are queued, and `notifiedAt` is set only once
 * every member's notice is queued, so a run that lost the queue sends it on
 * the next run.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import { FINANCE_ALERT_KINDS, type FinanceAlertKind } from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import { financeStatementModel } from '@/database/models/finance-statement.model'
import { tenantModel } from '@/database/models/tenant.model'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_alerts` table. A statement is hard-deleted, so its alerts go
 * with it; its account is only soft-deleted, so that reference has no cascade.
 */
export const financeAlertModel = pgTable(
  'finance_alerts',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 32 }).$type<FinanceAlertKind>().notNull(),
    /**
     * What makes the alert one alert, such as `due:{statementId}`.
     */
    dedupeKey: varchar('dedupe_key', { length: 100 }).notNull(),
    statementId: varchar('statement_id', { length: 36 }).references(
      () => financeStatementModel.id,
      { onDelete: 'cascade' }
    ),
    accountId: varchar('account_id', { length: 36 }).references(() => financeAccountModel.id),
    /**
     * The figures and names the notice states, fixed when the alert was
     * decided, so a resend says what the first attempt would have.
     */
    details: jsonb('details').$type<Record<string, unknown>>().notNull(),
    /**
     * False for a statement already past due when it was read: its notice is in-app only.
     */
    isEmailed: boolean('is_emailed').notNull(),
    /**
     * When every member's notice was queued; null while one still has to be.
     */
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One alert per event; the insert's ON CONFLICT DO NOTHING relies on it.
    uniqueIndex('finance_alerts_tenant_dedupe_unique').on(table.tenantId, table.dedupeKey),
    // The alerts still to send, which every run reads first.
    index('finance_alerts_tenant_pending_idx')
      .on(table.tenantId, table.createdAt)
      .where(sql`${table.notifiedAt} is null`),
    // A statement's alerts, which its delete cascades to.
    index('finance_alerts_tenant_statement_idx').on(table.tenantId, table.statementId),
    // An account's alerts, which its foreign key checks.
    index('finance_alerts_tenant_account_idx').on(table.tenantId, table.accountId),
    check(
      'finance_alerts_kind_check',
      sql`${table.kind} in (${sql.raw(sqlValueList(FINANCE_ALERT_KINDS))})`
    ),
  ]
)

/**
 * A finance_alerts row as read from the database.
 */
export type FinanceAlert = InferSelectModel<typeof financeAlertModel>

/**
 * A finance_alerts row as written to the database.
 */
export type NewFinanceAlert = InferInsertModel<typeof financeAlertModel>
