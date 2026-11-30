/**
 * @file The lines the forecast reads: a savings account's recent lines, which
 * tell whether an expected item's occurrence already happened, and the
 * spending lines its everyday average is built from, with the months that
 * hold any line. Card statements and balances come from the alert
 * repository's reads. Every query takes the tenant.
 */
import { sql } from 'drizzle-orm'
import type { ExpectedItemDirection } from '@/constants/finance.constants'
import { spendLinesCte } from '@/repositories/finance-spend.sql'
import { db, type DbExecutor } from '@/services/database.service'

/**
 * A line as an expected item's occurrence is matched against.
 */
export interface ForecastLine {
  postedOn: string
  direction: ExpectedItemDirection
  merchant: string
  amountMinor: number
}

/**
 * A spending line of a savings account, with the paise it adds to spending
 * (negative for a refund).
 */
export interface EverydayLine extends ForecastLine {
  spendMinor: number
}

/**
 * A raw line row; amounts arrive as text.
 */
type LineRow = {
  postedOn: string
  direction: 'debit' | 'credit'
  merchant: string
  amountMinor: string
}

/**
 * A raw row as a line.
 * @param row - The row.
 * @returns The line, a debit as an outflow.
 */
function lineOf(row: LineRow): ForecastLine {
  return {
    postedOn: row.postedOn,
    direction: row.direction === 'debit' ? 'outflow' : 'inflow',
    merchant: row.merchant,
    amountMinor: Number(row.amountMinor),
  }
}

/**
 * The forecast's reads.
 */
export class FinanceForecastRepository {
  /**
   * An account's lines posted between two days, card payments left out (a
   * card enters the forecast through its bill), oldest first.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param from - The first day, `YYYY-MM-DD`.
   * @param to - The last day, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The lines.
   */
  async listLines(
    tenantId: string,
    accountId: string,
    from: string,
    to: string,
    executor: DbExecutor = db
  ): Promise<ForecastLine[]> {
    const rows = await executor.execute<LineRow>(sql`
      select posted_on::text as "postedOn", direction, merchant, amount_minor::text as "amountMinor"
      from finance_transactions
      where tenant_id = ${tenantId} and account_id = ${accountId}
        and posted_on between ${from}::date and ${to}::date
        and not ('card_payment' = any(flags))
      order by posted_on, id`)
    return rows.map((row) => lineOf(row))
  }

  /**
   * How many calendar months between two days hold any line of an account,
   * whatever its kind, so a month with only a salary still counts.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param from - The first day, `YYYY-MM-DD`.
   * @param to - The last day, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The months, 0 when there is no line.
   */
  async countMonthsWithLines(
    tenantId: string,
    accountId: string,
    from: string,
    to: string,
    executor: DbExecutor = db
  ): Promise<number> {
    const [row] = await executor.execute<{ months: string }>(sql`
      select count(distinct date_trunc('month', posted_on))::text as months
      from finance_transactions
      where tenant_id = ${tenantId} and account_id = ${accountId}
        and posted_on between ${from}::date and ${to}::date`)
    return Number(row?.months ?? '0')
  }

  /**
   * The spending lines (the shared spend rule) of a live savings account
   * posted between two days, without lines flagged
   * `transfer` or `card_payment` even where a person's category makes them
   * spending, and without lines that add nothing.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param from - The first day, `YYYY-MM-DD`.
   * @param to - The last day, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The lines, oldest first.
   */
  async listEverydayLines(
    tenantId: string,
    accountId: string,
    from: string,
    to: string,
    executor: DbExecutor = db
  ): Promise<EverydayLine[]> {
    const onlySavings = sql`and t.account_id = ${accountId} and a.kind = 'savings'
      and not (t.flags && array['transfer', 'card_payment']::text[])`
    const rows = await executor.execute<LineRow & { spendMinor: string }>(sql`
      with lines as (${spendLinesCte(tenantId, from, to, onlySavings)})
      select l.posted_on::text as "postedOn", t.direction, t.merchant,
             t.amount_minor::text as "amountMinor", l.spend::text as "spendMinor"
      from lines l
      join finance_transactions t on t.tenant_id = ${tenantId} and t.id = l.id
      where l.spend <> 0
      order by l.posted_on, l.id`)
    return rows.map((row) => ({ ...lineOf(row), spendMinor: Number(row.spendMinor) }))
  }
}
