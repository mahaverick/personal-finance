/**
 * @file The holdings import: stores what a broker's holdings export says an
 * account held on its date as one snapshot with its rows, and makes it the
 * current snapshot of that account and date when it is the latest upload.
 * A holdings export has no transactions, no balance chain and no card
 * alerts. Nothing here logs or stores the full client id (`account_ref`),
 * a symbol, an ISIN or a quantity outside the snapshot's own rows.
 */
import {
  STATEMENT_ACCOUNT_MISMATCH_MESSAGE,
  STATEMENT_ACCOUNT_REMOVED_MESSAGE,
} from '@/constants/finance.constants'
import type { FinanceAccount } from '@/database/models/finance-account.model'
import type { FinanceStatement } from '@/database/models/finance-statement.model'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import { FinanceHoldingRepository } from '@/repositories/finance-holding.repository'
import {
  FinanceStatementRepository,
  type StatementImportChanges,
} from '@/repositories/finance-statement.repository'
import type { DbTransaction } from '@/services/database.service'
import type { HoldingsResult } from '@/services/finance/parser-client.service'

const accountRepository = new FinanceAccountRepository()
const holdingRepository = new FinanceHoldingRepository()
const statementRepository = new FinanceStatementRepository()

/**
 * The detail of a holdings export whose totals do not match its rows.
 */
const HOLDINGS_REVIEW_DETAIL =
  "This export's totals don't match its rows. Review the holdings against the broker's report."

/**
 * Whether an export belongs to an account: a Zerodha broker account whose
 * mask is the last four characters of the export's client id.
 * @param account - The account.
 * @param result - The parsed export.
 * @returns True when it matches.
 */
function isAccountMatch(account: FinanceAccount, result: HoldingsResult): boolean {
  return (
    account.institution === 'zerodha' &&
    account.kind === 'broker' &&
    account.numberMask === result.account_ref.slice(-4)
  )
}

/**
 * Store one holdings export. The caller holds the account row lock and the
 * statement's row lock: `setCurrent` clears then promotes without a lock of
 * its own, so only that lock keeps two imports (or an import and a delete)
 * of one account from racing into the partial unique index on the current
 * snapshot of an account and date.
 * @param tx - The import's transaction.
 * @param account - The locked account.
 * @param statement - The statement being imported.
 * @param result - The parsed export.
 * @returns The changes to record on the statement: `account_mismatch` with nothing stored, or `imported` / `needs_review` with the snapshot stored. The snapshot becomes current only once the caller has recorded them (`storeHoldingsImport`), because `setCurrent` reads statuses.
 */
async function importHoldings(
  tx: DbTransaction,
  account: FinanceAccount,
  statement: FinanceStatement,
  result: HoldingsResult
): Promise<StatementImportChanges> {
  if (!isAccountMatch(account, result)) {
    return { status: 'account_mismatch', statusDetail: STATEMENT_ACCOUNT_MISMATCH_MESSAGE }
  }
  await holdingRepository.insertSnapshot(
    {
      tenantId: statement.tenantId,
      accountId: account.id,
      statementId: statement.id,
      asOf: result.as_of,
      summary: result.summary,
    },
    result.holdings.map((row) => ({
      assetClass: row.asset_class,
      symbol: row.symbol,
      isin: row.isin,
      sector: row.sector,
      instrumentType: row.instrument_type,
      quantity: row.quantity,
      quantityAvailable: row.quantity_available,
      quantityLongTerm: row.quantity_long_term,
      quantityPledgedMargin: row.quantity_pledged_margin,
      quantityPledgedLoan: row.quantity_pledged_loan,
      quantityDiscrepant: row.quantity_discrepant,
      averagePriceMinor: row.average_price_minor,
      lastPriceMinor: row.last_price_minor,
      investedMinor: row.invested_minor,
      presentMinor: row.present_minor,
      pnlMinor: row.pnl_minor,
      lineNo: row.line_no,
    })),
    tx
  )
  const { ok, checks, quantity_basis: quantityBasis } = result.reconciliation
  return {
    status: ok ? 'imported' : 'needs_review',
    statusDetail: ok ? null : HOLDINGS_REVIEW_DETAIL,
    periodStart: result.as_of,
    periodEnd: result.as_of,
    summary: result.summary,
    reconciliation: { ok, parser_ok: ok, checks, quantity_basis: quantityBasis },
    parserFormat: result.format,
    importedCount: result.holdings.length,
  }
}

/**
 * The import's transaction for a holdings export: lock the account row, then
 * the statement row (the order every import and delete takes), store the
 * export and record the outcome. A statement that is no longer `parsing` is
 * left alone.
 * @param tx - The transaction.
 * @param tenantId - The household.
 * @param statementId - The statement.
 * @param result - The parsed export.
 * @returns The statement as stored, or undefined when it is gone or finished.
 */
export async function storeHoldingsImport(
  tx: DbTransaction,
  tenantId: string,
  statementId: string,
  result: HoldingsResult
): Promise<FinanceStatement | undefined> {
  const current = await statementRepository.findById(tenantId, statementId, tx)
  if (!current) return undefined
  const account = await accountRepository.lockLive(tenantId, current.accountId, tx)
  if (!account) {
    return statementRepository.setStatusIfPending(
      tenantId,
      statementId,
      { status: 'failed', statusDetail: STATEMENT_ACCOUNT_REMOVED_MESSAGE },
      tx
    )
  }
  const statement = await statementRepository.lockById(tenantId, statementId, tx)
  if (statement?.status !== 'parsing') return undefined
  const changes = await importHoldings(tx, account, statement, result)
  const recorded = await statementRepository.recordImport(tenantId, statementId, changes, tx)
  // After the status is stored (setCurrent promotes only imported or needs_review uploads), and under the account lock taken above.
  if (recorded && changes.status !== 'account_mismatch') {
    await holdingRepository.setCurrent(account.id, result.as_of, tx)
  }
  return recorded
}
