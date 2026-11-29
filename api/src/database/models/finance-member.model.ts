/**
 * @file The `finance_members` table: the people of a household as statements
 * name them. A row is made for each tenant membership the first time the
 * household's members are read, and survives its user (`user_id` is set null).
 */
import { sql, type InferSelectModel } from 'drizzle-orm'
import { pgTable, text, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core'
import { FINANCE_NAME_MAX_LENGTH } from '@/constants/finance.constants'
import { tenantModel } from '@/database/models/tenant.model'
import { userModel } from '@/database/models/user.model'

/**
 * The `finance_members` table. `statement_names` holds the uppercased names
 * as printed on a statement, so an import can tell whose statement it is.
 */
export const financeMemberModel = pgTable(
  'finance_members',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    /**
     * The user this person is; null once that user is purged.
     */
    userId: varchar('user_id', { length: 36 }).references(() => userModel.id, {
      onDelete: 'set null',
    }),
    displayName: varchar('display_name', { length: FINANCE_NAME_MAX_LENGTH }).notNull(),
    statementNames: text('statement_names')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One person per user per household; the insert that backfills a membership relies on it.
    uniqueIndex('finance_members_tenant_user_unique')
      .on(table.tenantId, table.userId)
      .where(sql`${table.userId} is not null`),
  ]
)

/**
 * A finance_members row as read from the database.
 */
export type FinanceMember = InferSelectModel<typeof financeMemberModel>
