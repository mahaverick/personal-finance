/**
 * @file The `finance_statements` table: one uploaded bank or card statement
 * PDF of an account. The PDF itself lives encrypted in object storage under
 * `fileKey`; the row holds its hash (to refuse the same file twice), its
 * status and what the import found. It never holds the PDF's text.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import {
  FINANCE_STATEMENT_FORMATS,
  FINANCE_STATEMENT_STATUSES,
  type FinanceStatementFormat,
  type FinanceStatementStatus,
} from '@/constants/finance.constants'
import { financeAccountModel } from '@/database/models/finance-account.model'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_statements` table. A statement is hard-deleted with its
 * object; its account is only soft-deleted, so the account reference has no
 * cascade.
 */
export const financeStatementModel = pgTable(
  'finance_statements',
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
     * Who uploaded it; null once that user is purged.
     */
    uploadedByUserId: varchar('uploaded_by_user_id', { length: 36 }).references(
      () => userModel.id,
      { onDelete: 'set null' }
    ),
    /**
     * The object key, `tenants/{tenantId}/statements/{id}.pdf`.
     */
    fileKey: varchar('file_key', { length: 200 }).notNull(),
    /**
     * The SHA-256 of the PDF bytes, lowercase hex.
     */
    fileSha256: char('file_sha256', { length: 64 }).notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    status: varchar('status', { length: 20 }).$type<FinanceStatementStatus>().notNull(),
    /**
     * What the person should know about the status, in plain words; null while nothing needs saying.
     */
    statusDetail: text('status_detail'),
    periodStart: date('period_start', { mode: 'string' }),
    periodEnd: date('period_end', { mode: 'string' }),
    summary: jsonb('summary').$type<Record<string, unknown>>(),
    reconciliation: jsonb('reconciliation').$type<Record<string, unknown>>(),
    parserFormat: varchar('parser_format', { length: 24 }).$type<FinanceStatementFormat>(),
    importedCount: integer('imported_count'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // The same file is one statement of an account; the upload's duplicate check reads it.
    uniqueIndex('finance_statements_account_sha_unique').on(
      table.tenantId,
      table.accountId,
      table.fileSha256
    ),
    // The household's statements in upload order, both ways.
    index('finance_statements_tenant_created_idx').on(table.tenantId, table.createdAt, table.id),
    // One account's statements in upload order.
    index('finance_statements_tenant_account_created_idx').on(
      table.tenantId,
      table.accountId,
      table.createdAt,
      table.id
    ),
    check(
      'finance_statements_status_check',
      sql`${table.status} in (${sql.raw(sqlValueList(FINANCE_STATEMENT_STATUSES))})`
    ),
    check(
      'finance_statements_parser_format_check',
      sql`${table.parserFormat} is null or ${table.parserFormat} in (${sql.raw(sqlValueList(FINANCE_STATEMENT_FORMATS))})`
    ),
    check('finance_statements_file_sha256_check', sql`${table.fileSha256} ~ '^[0-9a-f]{64}$'`),
  ]
)

/**
 * A finance_statements row as read from the database.
 */
export type FinanceStatement = InferSelectModel<typeof financeStatementModel>

/**
 * A finance_statements row as written to the database.
 */
export type NewFinanceStatement = InferInsertModel<typeof financeStatementModel>
