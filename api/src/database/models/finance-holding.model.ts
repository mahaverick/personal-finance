/**
 * @file The `finance_holdings` table: one holding of a snapshot. Money is
 * integer paise; quantities are exact decimals, read back as strings.
 * `quantity` is the held quantity (available plus pledged), the one values and
 * sums use; the other quantity columns are the export's own, stored as is.
 */
import { sql, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import {
  bigint,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'
import { HOLDING_ASSET_CLASSES, type HoldingAssetClass } from '@/constants/finance.constants'
import { financeHoldingSnapshotModel } from '@/database/models/finance-holding-snapshot.model'
import { tenantModel } from '@/database/models/tenant.model'
import { sqlValueList } from '@/utilities/sql-value-list.utilities'

/**
 * The `finance_holdings` table. A row goes with its snapshot.
 */
export const financeHoldingModel = pgTable(
  'finance_holdings',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: varchar('tenant_id', { length: 36 })
      .notNull()
      .references(() => tenantModel.id, { onDelete: 'cascade' }),
    snapshotId: varchar('snapshot_id', { length: 36 })
      .notNull()
      .references(() => financeHoldingSnapshotModel.id, { onDelete: 'cascade' }),
    assetClass: varchar('asset_class', { length: 12 }).$type<HoldingAssetClass>().notNull(),
    symbol: text('symbol').notNull(),
    isin: varchar('isin', { length: 12 }).notNull(),
    sector: text('sector'),
    instrumentType: text('instrument_type'),
    quantity: numeric('quantity').notNull(),
    quantityAvailable: numeric('quantity_available').notNull(),
    /**
     * Null when the export has no long-term column for the row.
     */
    quantityLongTerm: numeric('quantity_long_term'),
    quantityPledgedMargin: numeric('quantity_pledged_margin').notNull(),
    quantityPledgedLoan: numeric('quantity_pledged_loan').notNull(),
    quantityDiscrepant: numeric('quantity_discrepant').notNull(),
    averagePriceMinor: bigint('average_price_minor', { mode: 'number' }).notNull(),
    lastPriceMinor: bigint('last_price_minor', { mode: 'number' }).notNull(),
    investedMinor: bigint('invested_minor', { mode: 'number' }).notNull(),
    presentMinor: bigint('present_minor', { mode: 'number' }).notNull(),
    pnlMinor: bigint('pnl_minor', { mode: 'number' }).notNull(),
    lineNo: integer('line_no').notNull(),
  },
  (table) => [
    // A snapshot's rows in sheet order, which its delete cascades to.
    uniqueIndex('finance_holdings_snapshot_line_unique').on(table.snapshotId, table.lineNo),
    index('finance_holdings_tenant_snapshot_idx').on(table.tenantId, table.snapshotId),
    check(
      'finance_holdings_asset_class_check',
      sql`${table.assetClass} in (${sql.raw(sqlValueList(HOLDING_ASSET_CLASSES))})`
    ),
  ]
)

/**
 * A finance_holdings row as read from the database.
 */
export type FinanceHolding = InferSelectModel<typeof financeHoldingModel>

/**
 * A finance_holdings row as written to the database.
 */
export type NewFinanceHolding = InferInsertModel<typeof financeHoldingModel>
