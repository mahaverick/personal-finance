/**
 * @file The `finance_accounts` table: a household's bank, card, broker and
 * loan accounts, which statements and transactions attach to. It holds only
 * the last four digits of a number, and a statement password sealed with the
 * data key (`passwordSealed`), never in the clear.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import {
  FINANCE_ACCOUNT_KINDS,
  FINANCE_INSTITUTIONS,
  FINANCE_NAME_MAX_LENGTH,
  FINANCE_NUMBER_MASK_LENGTH,
  FINANCE_STATEMENT_FORMATS,
  type FinanceAccountKind,
  type FinanceInstitution,
  type FinanceStatementFormat,
} from '@/constants/finance.constants'
import { financeMemberModel } from '@/database/models/finance-member.model'
import { tenantModel } from '@/database/models/tenant.model'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_accounts` table. An account is soft-deleted (`deleted_at`), so
 * its statements and transactions stay; the unique index covers live rows only.
 */
export const financeAccountModel = pgTable(
  'finance_accounts',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    institution: varchar('institution', { length: 16 }).$type<FinanceInstitution>().notNull(),
    kind: varchar('kind', { length: 16 }).$type<FinanceAccountKind>().notNull(),
    /**
     * The statement layout a parser exists for; null for an account tracked by hand.
     */
    statementFormat: varchar('statement_format', { length: 24 }).$type<FinanceStatementFormat>(),
    name: varchar('name', { length: FINANCE_NAME_MAX_LENGTH }).notNull(),
    /**
     * The last four digits only. A full number is never stored.
     */
    numberMask: varchar('number_mask', { length: FINANCE_NUMBER_MASK_LENGTH }).notNull(),
    /**
     * The person the account belongs to; null for a joint account.
     */
    ownerMemberId: varchar('owner_member_id', { length: 36 }).references(
      () => financeMemberModel.id
    ),
    /**
     * The savings account a credit card's bill is paid from; credit cards only.
     */
    paysFromAccountId: varchar('pays_from_account_id', { length: 36 }),
    /**
     * The statement PDF password, sealed by `encryptString`; null when none is saved.
     */
    passwordSealed: text('password_sealed'),
    /**
     * Whether the statement-overdue alert may remind the household about this
     * account (savings accounts and cards only); on by default.
     */
    statementRemindersEnabled: boolean('statement_reminders_enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'finance_accounts_pays_from_account_id_fk',
      columns: [table.paysFromAccountId],
      foreignColumns: [table.id],
    }),
    // A mask repeats across institutions and kinds, never within one, among live accounts.
    uniqueIndex('finance_accounts_live_unique')
      .on(table.tenantId, table.institution, table.kind, table.numberMask)
      .where(sql`${table.deletedAt} is null`),
    index('finance_accounts_tenant_owner_idx').on(table.tenantId, table.ownerMemberId),
    index('finance_accounts_tenant_pays_from_idx').on(table.tenantId, table.paysFromAccountId),
    check(
      'finance_accounts_institution_check',
      sql`${table.institution} in (${sql.raw(sqlValueList(FINANCE_INSTITUTIONS))})`
    ),
    check(
      'finance_accounts_kind_check',
      sql`${table.kind} in (${sql.raw(sqlValueList(FINANCE_ACCOUNT_KINDS))})`
    ),
    check(
      'finance_accounts_statement_format_check',
      sql`${table.statementFormat} is null or ${table.statementFormat} in (${sql.raw(sqlValueList(FINANCE_STATEMENT_FORMATS))})`
    ),
    check('finance_accounts_number_mask_check', sql`${table.numberMask} ~ '^[0-9]{4}$'`),
    check(
      'finance_accounts_pays_from_check',
      sql`${table.paysFromAccountId} is null or ${table.kind} = 'credit_card'`
    ),
  ]
)

/**
 * A finance_accounts row as read from the database.
 */
export type FinanceAccount = InferSelectModel<typeof financeAccountModel>

/**
 * A finance_accounts row as written to the database.
 */
export type NewFinanceAccount = InferInsertModel<typeof financeAccountModel>
