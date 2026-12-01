/**
 * @file Query access to `finance_alerts`, and the reads the card-bill alerts
 * decide on: a household's card statements, what was paid towards a bill
 * from either side, and the last known balance of the account that pays it. Every query takes the
 * tenant, except the two that find which households the daily run visits,
 * which return tenant ids and nothing else.
 */
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import { CARD_ISSUER_MARKERS } from '@/constants/finance-transfer.constants'
import type { FinanceAccountKind, FinanceInstitution } from '@/constants/finance.constants'
import {
  financeAlertModel,
  type FinanceAlert,
  type NewFinanceAlert,
} from '@/database/models/finance-alert.model'
import { db, type DbExecutor } from '@/services/database.service'

const alert = financeAlertModel

/**
 * A stored card statement of a live card, with what the alerts read of its account.
 */
export type CardStatementRow = {
  id: string
  accountId: string
  periodEnd: string
  summary: Record<string, unknown>
  cardName: string
  cardMask: string
  cardInstitution: FinanceInstitution
  paysFromAccountId: string | null
  paysFromName: string | null
  paysFromMask: string | null
}

/**
 * The last balance known for an account, from a line or a statement.
 */
export interface KnownBalance {
  balanceMinor: number
  /**
   * The day the balance was read on, `YYYY-MM-DD`.
   */
  asOf: string
}

/**
 * The payments towards a card's bill posted after one day and up to another,
 * one row per payment (its day and paise), as `sumBillPayments` describes.
 * @param tenantId - The household.
 * @param card - The card account, its last four digits and its issuer.
 * @param card.id - The card account.
 * @param card.mask - Its last four digits.
 * @param card.institution - The bank that issued it.
 * @param payingAccountId - The live account the card is paid from, or null for none.
 * @param after - A payment on or before this day is not counted.
 * @param through - The last day counted.
 * @returns The query, with columns `posted_on` and `amount_minor`.
 */
function billPaymentLines(
  tenantId: string,
  card: { id: string; mask: string; institution: FinanceInstitution },
  payingAccountId: string | null,
  after: string,
  through: string
): SQL {
  const markers = sql.join(
    CARD_ISSUER_MARKERS[card.institution].map((marker) => sql`${`%${marker}%`}`),
    sql`, `
  )
  return sql`
      select c.posted_on, c.amount_minor
      from finance_transactions c
      where c.tenant_id = ${tenantId}
        and c.account_id = ${card.id}
        and c.direction = 'credit'
        and 'transfer' = any(c.flags)
        and c.posted_on > ${after}::date and c.posted_on <= ${through}::date
      union all
      select d.posted_on, d.amount_minor
      from finance_transactions d
      where d.tenant_id = ${tenantId}
        and d.account_id = ${payingAccountId}
        and d.direction = 'debit'
        and 'card_payment' = any(d.flags)
        and d.posted_on > ${after}::date and d.posted_on <= ${through}::date
        and case
          when exists (
            select 1
            from finance_transactions o
            join finance_accounts oa on oa.tenant_id = o.tenant_id and oa.id = o.account_id
            where o.tenant_id = ${tenantId}
              and o.transfer_group_id = d.transfer_group_id
              and o.id <> d.id
              and o.direction = 'credit'
              and oa.kind = 'credit_card'
          ) then not exists (
            select 1
            from finance_transactions o
            join finance_accounts oa on oa.tenant_id = o.tenant_id and oa.id = o.account_id
            where o.tenant_id = ${tenantId}
              and o.transfer_group_id = d.transfer_group_id
              and o.id <> d.id
              and o.direction = 'credit'
              and oa.kind = 'credit_card'
              and (
                oa.id <> ${card.id}
                or (o.posted_on > ${after}::date and o.posted_on <= ${through}::date)
              )
          )
          when d.description ~ ('(^|[^0-9])' || ${card.mask} || '([^0-9]|$)')
            or d.merchant ~ ('(^|[^0-9])' || ${card.mask} || '([^0-9]|$)')
            then true
          when exists (
            select 1 from finance_accounts n
            where n.tenant_id = ${tenantId} and n.kind = 'credit_card'
              and n.id <> ${card.id}
              and (
                d.description ~ ('(^|[^0-9])' || n.number_mask || '([^0-9]|$)')
                or d.merchant ~ ('(^|[^0-9])' || n.number_mask || '([^0-9]|$)')
              )
          ) then false
          when replace(d.merchant, ' ', '') like any (array[${markers}]::text[]) then (
            select count(*) from finance_accounts f
            where f.tenant_id = ${tenantId} and f.kind = 'credit_card' and f.deleted_at is null
              and f.institution = ${card.institution}
              and f.pays_from_account_id = ${payingAccountId}
          ) = 1
          else false
        end`
}

/**
 * A live account and the last day its imported statements reach.
 */
export type LatestStatementEnd = {
  accountId: string
  name: string
  kind: FinanceAccountKind
  /**
   * `YYYY-MM-DD`.
   */
  periodEnd: string
}

/**
 * A recent debit that may be unusual.
 */
export type UnusualCandidate = {
  id: string
  accountId: string
  accountName: string
  /**
   * `YYYY-MM-DD`.
   */
  postedOn: string
  merchant: string
  amountMinor: number
  /**
   * The line's stable identity within its account; keeps its alert one alert
   * when the statement is deleted and imported again.
   */
  fingerprint: string
}

/**
 * Query access to `finance_alerts` and the alerts' reads.
 */
export class FinanceAlertRepository {
  /**
   * Record alerts, skipping any whose key the household already holds.
   * @param rows - The alerts.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The ids of the rows inserted.
   */
  async insertNew(rows: NewFinanceAlert[], executor: DbExecutor = db): Promise<string[]> {
    if (rows.length === 0) return []
    const inserted = await executor
      .insert(alert)
      .values(rows)
      .onConflictDoNothing({ target: [alert.tenantId, alert.dedupeKey] })
      .returning({ id: alert.id })
    return inserted.map((row) => row.id)
  }

  /**
   * Every dedupe key the household holds.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The keys.
   */
  async listKeys(tenantId: string, executor: DbExecutor = db): Promise<Set<string>> {
    const rows = await executor
      .select({ dedupeKey: alert.dedupeKey })
      .from(alert)
      .where(eq(alert.tenantId, tenantId))
    return new Set(rows.map((row) => row.dedupeKey))
  }

  /**
   * The household's alerts whose notices are not all queued yet, oldest first.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows.
   */
  async listPending(tenantId: string, executor: DbExecutor = db): Promise<FinanceAlert[]> {
    return executor
      .select()
      .from(alert)
      .where(and(eq(alert.tenantId, tenantId), isNull(alert.notifiedAt)))
      .orderBy(asc(alert.createdAt), asc(alert.id))
  }

  /**
   * Mark an alert's notices as queued.
   * @param tenantId - The household.
   * @param id - The alert.
   * @param at - When.
   * @param executor - Where to run the query. Defaults to the pool.
   */
  async markNotified(
    tenantId: string,
    id: string,
    at: Date,
    executor: DbExecutor = db
  ): Promise<void> {
    await executor
      .update(alert)
      .set({ notifiedAt: at })
      .where(and(eq(alert.tenantId, tenantId), eq(alert.id, id), isNull(alert.notifiedAt)))
  }

  /**
   * The households the daily run visits: every live one with a live card or
   * an alert still to send. Ids only; each is then read on its own.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The tenant ids.
   */
  async listTenantIdsToEvaluate(executor: DbExecutor = db): Promise<string[]> {
    const rows = await executor.execute<{ tenantId: string }>(sql`
      select a.tenant_id as "tenantId" from finance_accounts a
      join tenants t on t.id = a.tenant_id and t.deleted_at is null
      where a.kind = 'credit_card' and a.deleted_at is null
      union
      select f.tenant_id as "tenantId" from finance_alerts f
      join tenants t on t.id = f.tenant_id and t.deleted_at is null
      where f.notified_at is null`)
    return rows.map((row) => row.tenantId)
  }

  /**
   * When each of the household's live budgets was created.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The creation instants by budget id.
   */
  async budgetCreatedAt(tenantId: string, executor: DbExecutor = db): Promise<Map<string, Date>> {
    const rows = await executor.execute<{ id: string; createdAt: Date }>(sql`
      select id, created_at as "createdAt" from finance_budgets
      where tenant_id = ${tenantId} and deleted_at is null`)
    return new Map(rows.map((row) => [row.id, new Date(row.createdAt)]))
  }

  /**
   * The households the budget alerts visit: every live one with a live
   * budget or spend target.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The tenant ids.
   */
  async listTenantIdsWithBudgetsOrTargets(executor: DbExecutor = db): Promise<string[]> {
    const rows = await executor.execute<{ tenantId: string }>(sql`
      select b.tenant_id as "tenantId" from finance_budgets b
      join tenants t on t.id = b.tenant_id and t.deleted_at is null
      where b.deleted_at is null
      union
      select g.tenant_id as "tenantId" from finance_spend_targets g
      join tenants t on t.id = g.tenant_id and t.deleted_at is null
      where g.deleted_at is null
      union
      select f.tenant_id as "tenantId" from finance_alerts f
      join tenants t on t.id = f.tenant_id and t.deleted_at is null
      where f.notified_at is null and f.statement_id is null`)
    return rows.map((row) => row.tenantId)
  }

  /**
   * Whether the household has a live savings account.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when it has one.
   */
  async hasLiveSavings(tenantId: string, executor: DbExecutor = db): Promise<boolean> {
    const rows = await executor.execute(sql`
      select 1 from finance_accounts
      where tenant_id = ${tenantId} and kind = 'savings' and deleted_at is null limit 1`)
    return rows.length > 0
  }

  /**
   * The households the forecast alert visits: every live one with a live
   * savings account, or a forecast alert still to send.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The tenant ids.
   */
  async listTenantIdsWithSavings(executor: DbExecutor = db): Promise<string[]> {
    const rows = await executor.execute<{ tenantId: string }>(sql`
      select a.tenant_id as "tenantId" from finance_accounts a
      join tenants t on t.id = a.tenant_id and t.deleted_at is null
      where a.kind = 'savings' and a.deleted_at is null
      union
      select f.tenant_id as "tenantId" from finance_alerts f
      join tenants t on t.id = f.tenant_id and t.deleted_at is null
      where f.notified_at is null and f.kind = 'forecast_shortfall'`)
    return rows.map((row) => row.tenantId)
  }

  /**
   * The households the unusual-transaction alert visits: every live one with
   * a debit on a live account imported since a day, or an unusual-transaction
   * alert still to send.
   * @param importedFrom - The first import day that counts, `YYYY-MM-DD` in `timeZone`.
   * @param timeZone - The zone the import day is read in.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The tenant ids.
   */
  async listTenantIdsWithRecentImports(
    importedFrom: string,
    timeZone: string,
    executor: DbExecutor = db
  ): Promise<string[]> {
    const rows = await executor.execute<{ tenantId: string }>(sql`
      select distinct c.tenant_id as "tenantId" from finance_transactions c
      join finance_accounts a on a.id = c.account_id and a.deleted_at is null
      join tenants t on t.id = c.tenant_id and t.deleted_at is null
      where c.direction = 'debit'
        and c.created_at >= (${importedFrom}::date::timestamp at time zone ${timeZone})
      union
      select f.tenant_id as "tenantId" from finance_alerts f
      join tenants t on t.id = f.tenant_id and t.deleted_at is null
      where f.notified_at is null and f.kind = 'unusual_transaction'`)
    return rows.map((row) => row.tenantId)
  }

  /**
   * The household's debits on live accounts, of at least an amount, that
   * carry none of the excluded flags, posted since a day and imported within
   * a span of days.
   * @param tenantId - The household.
   * @param window - Which lines count.
   * @param window.postedFrom - The earliest posting day, `YYYY-MM-DD`.
   * @param window.importedFrom - The first import day, `YYYY-MM-DD` in `window.timeZone`.
   * @param window.importedTo - The last import day, `YYYY-MM-DD` in `window.timeZone`.
   * @param window.timeZone - The zone the import days are read in.
   * @param minAmountMinor - The smallest amount in paise.
   * @param excludedFlags - Flags that rule a line out.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The lines, oldest first.
   */
  async listUnusualCandidates(
    tenantId: string,
    window: { postedFrom: string; importedFrom: string; importedTo: string; timeZone: string },
    minAmountMinor: number,
    excludedFlags: readonly string[],
    executor: DbExecutor = db
  ): Promise<UnusualCandidate[]> {
    const flags = sql.join(
      excludedFlags.map((flag) => sql`${flag}`),
      sql`, `
    )
    const rows = await executor.execute<UnusualCandidate>(sql`
      select c.id, c.account_id as "accountId", a.name as "accountName",
             to_char(c.posted_on, 'YYYY-MM-DD') as "postedOn", c.merchant,
             c.amount_minor::float8 as "amountMinor", c.fingerprint
      from finance_transactions c
      join finance_accounts a on a.id = c.account_id and a.deleted_at is null
      where c.tenant_id = ${tenantId} and c.direction = 'debit'
        and c.posted_on >= ${window.postedFrom}::date and c.amount_minor >= ${minAmountMinor}
        and c.created_at >= (${window.importedFrom}::date::timestamp at time zone ${window.timeZone})
        and c.created_at < ((${window.importedTo}::date + 1)::timestamp at time zone ${window.timeZone})
        and not (c.flags && array[${flags}]::text[])
      order by c.posted_on, c.id`)
    return [...rows]
  }

  /**
   * The merchant and day of the household's lines posted within a window, in
   * either direction and on any account, that may name one of the merchants
   * (a superset: the name's first word, letters and digits only, appears in
   * the stored merchant), for the new-merchant check.
   * @param tenantId - The household.
   * @param from - The first day, `YYYY-MM-DD`.
   * @param to - The last day, `YYYY-MM-DD`.
   * @param firstWords - The first word of each normalised merchant, letters and digits only.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns One row per merchant and day.
   */
  async listMerchantDays(
    tenantId: string,
    from: string,
    to: string,
    firstWords: string[],
    executor: DbExecutor = db
  ): Promise<{ merchant: string; postedOn: string }[]> {
    if (firstWords.length === 0) return []
    const patterns = sql.join(
      firstWords.map((word) => sql`${`%${word}%`}`),
      sql`, `
    )
    const rows = await executor.execute<{ merchant: string; postedOn: string }>(sql`
      select distinct merchant, to_char(posted_on, 'YYYY-MM-DD') as "postedOn"
      from finance_transactions
      where tenant_id = ${tenantId} and posted_on >= ${from}::date and posted_on <= ${to}::date
        and regexp_replace(upper(merchant), '[^A-Z0-9]', '', 'g') like any (array[${patterns}]::text[])`)
    return [...rows]
  }

  /**
   * Which of some dedupe keys the household already holds.
   * @param tenantId - The household.
   * @param keys - The keys to look for.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The keys that exist.
   */
  async listExistingKeys(
    tenantId: string,
    keys: string[],
    executor: DbExecutor = db
  ): Promise<Set<string>> {
    if (keys.length === 0) return new Set()
    const rows = await executor
      .select({ dedupeKey: alert.dedupeKey })
      .from(alert)
      .where(and(eq(alert.tenantId, tenantId), inArray(alert.dedupeKey, keys)))
    return new Set(rows.map((row) => row.dedupeKey))
  }

  /**
   * The first day any line of each of the household's accounts was posted.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns Account id to `YYYY-MM-DD`; an account with no line is absent.
   */
  async listEarliestLineDays(
    tenantId: string,
    executor: DbExecutor = db
  ): Promise<Map<string, string>> {
    const rows = await executor.execute<{ accountId: string; day: string }>(sql`
      select account_id as "accountId", to_char(min(posted_on), 'YYYY-MM-DD') as day
      from finance_transactions where tenant_id = ${tenantId} group by account_id`)
    return new Map(rows.map((row) => [row.accountId, row.day]))
  }

  /**
   * The households the statement-overdue alert visits: every live one with a
   * live account that has an imported statement, or a statement-overdue alert
   * still to send.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The tenant ids.
   */
  async listTenantIdsWithStatements(executor: DbExecutor = db): Promise<string[]> {
    const rows = await executor.execute<{ tenantId: string }>(sql`
      select distinct s.tenant_id as "tenantId" from finance_statements s
      join finance_accounts a on a.id = s.account_id and a.deleted_at is null
      join tenants t on t.id = s.tenant_id and t.deleted_at is null
      where s.status in ('imported', 'needs_review') and s.period_end is not null
      union
      select f.tenant_id as "tenantId" from finance_alerts f
      join tenants t on t.id = f.tenant_id and t.deleted_at is null
      where f.notified_at is null and f.kind = 'statement_overdue'`)
    return rows.map((row) => row.tenantId)
  }

  /**
   * Each live savings account and card of the household with statement
   * reminders on that has an imported statement (imported or needing review)
   * with a period, and the last day any of them reaches. Any other account is
   * not listed.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns One row per account.
   */
  async listLatestStatementEnds(
    tenantId: string,
    executor: DbExecutor = db
  ): Promise<LatestStatementEnd[]> {
    const rows = await executor.execute<LatestStatementEnd>(sql`
      select a.id as "accountId", a.name, a.kind,
             to_char(max(s.period_end), 'YYYY-MM-DD') as "periodEnd"
      from finance_accounts a
      join finance_statements s on s.account_id = a.id and s.tenant_id = a.tenant_id
      where a.tenant_id = ${tenantId} and a.deleted_at is null
        and a.kind in ('savings', 'credit_card') and a.statement_reminders_enabled
        and s.status in ('imported', 'needs_review') and s.period_end is not null
      group by a.id, a.name, a.kind
      order by a.name, a.id`)
    return [...rows]
  }

  /**
   * The household's stored card statements of live cards that have a period
   * and a summary, with each card's name and the live account it is paid
   * from (null when unset or removed), oldest period first.
   * @param tenantId - The household.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The rows.
   */
  async listCardStatements(
    tenantId: string,
    executor: DbExecutor = db
  ): Promise<CardStatementRow[]> {
    const rows = await executor.execute<CardStatementRow>(sql`
      select s.id, s.account_id as "accountId", s.period_end::text as "periodEnd", s.summary,
             a.name as "cardName", a.number_mask as "cardMask", a.institution as "cardInstitution",
             p.id as "paysFromAccountId", p.name as "paysFromName", p.number_mask as "paysFromMask"
      from finance_statements s
      join finance_accounts a
        on a.tenant_id = s.tenant_id and a.id = s.account_id
       and a.kind = 'credit_card' and a.deleted_at is null
      left join finance_accounts p
        on p.tenant_id = a.tenant_id and p.id = a.pays_from_account_id and p.deleted_at is null
      where s.tenant_id = ${tenantId}
        and s.status in ('imported', 'needs_review')
        and s.period_end is not null
        and s.summary is not null
      order by s.period_end, s.id`)
    return [...rows]
  }

  /**
   * What was paid towards a card's bill after its statement date and up to a
   * day, in paise, each payment once, by the day it was posted on:
   * - the card's credits flagged `transfer` (bill payments, paired or not);
   * - the paying account's debits flagged `card_payment` that are not
   *   already counted as a card's credit. A debit paired with this card's
   *   credit inside the window is that credit; one paired with another
   *   card's credit pays that card. A debit paired with this card's credit
   *   outside the window (paid on the due date, posted by the card the day
   *   after) counts on its own day.
   * - An unpaired debit counts when its narration names this card's last
   *   four digits, or names no card's, removed ones included, carries the
   *   marker of this card's issuer (`CARD_ISSUER_MARKERS`), and the account
   *   pays no other live card of that issuer. A number is named only
   *   as four digits with no digit on either side (`XXXXXX8406`), never
   *   inside a longer reference or amount. An aggregator's payment (CRED,
   *   Google Pay) carries no issuer marker, so it counts only by number.
   * @param tenantId - The household.
   * @param card - The card account, its last four digits and its issuer.
   * @param card.id - The card account.
   * @param card.mask - Its last four digits.
   * @param card.institution - The bank that issued it.
   * @param payingAccountId - The live account the card is paid from, or null for none.
   * @param after - The statement date, `YYYY-MM-DD`; a payment on it is not counted.
   * @param through - The last day counted, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The total.
   */
  async sumBillPayments(
    tenantId: string,
    card: { id: string; mask: string; institution: FinanceInstitution },
    payingAccountId: string | null,
    after: string,
    through: string,
    executor: DbExecutor = db
  ): Promise<number> {
    const [row] = await executor.execute<{ total: string }>(sql`
      select coalesce(sum(p.amount_minor), 0)::text as total
      from (${billPaymentLines(tenantId, card, payingAccountId, after, through)}) p`)
    return Number(row?.total ?? '0')
  }

  /**
   * The same payments as `sumBillPayments`, summed per day they were posted
   * on; the window decides which side of a paired payment counts, so the days
   * add up to the window's total.
   * @param tenantId - The household.
   * @param card - The card account, its last four digits and its issuer.
   * @param card.id - The card account.
   * @param card.mask - Its last four digits.
   * @param card.institution - The bank that issued it.
   * @param payingAccountId - The live account the card is paid from, or null for none.
   * @param after - A payment on or before this day is not counted.
   * @param through - The last day counted, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns Each day with a payment and its paise, oldest first.
   */
  async listBillPayments(
    tenantId: string,
    card: { id: string; mask: string; institution: FinanceInstitution },
    payingAccountId: string | null,
    after: string,
    through: string,
    executor: DbExecutor = db
  ): Promise<{ on: string; amountMinor: number }[]> {
    const rows = await executor.execute<{ on: string; amountMinor: string }>(sql`
      select p.posted_on::text as "on", sum(p.amount_minor)::text as "amountMinor"
      from (${billPaymentLines(tenantId, card, payingAccountId, after, through)}) p
      group by p.posted_on
      order by p.posted_on`)
    return rows.map((row) => ({ on: row.on, amountMinor: Number(row.amountMinor) }))
  }

  /**
   * Whether an account's lines are known through a day: a stored statement
   * of it ends on or after the day, or one of its lines is posted on or after it.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param day - `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns True when the account's activity through the day is imported.
   */
  async isKnownThrough(
    tenantId: string,
    accountId: string,
    day: string,
    executor: DbExecutor = db
  ): Promise<boolean> {
    const [row] = await executor.execute<{ known: boolean }>(sql`
      select exists (
        select 1 from finance_statements
        where tenant_id = ${tenantId} and account_id = ${accountId}
          and status in ('imported', 'needs_review') and period_end >= ${day}::date
      ) or exists (
        select 1 from finance_transactions
        where tenant_id = ${tenantId} and account_id = ${accountId} and posted_on >= ${day}::date
      ) as known`)
    return row?.known === true
  }

  /**
   * The last balance known for an account: the running balance after its
   * latest line that prints one (by posting day, then the order lines were
   * stored), unless a stored statement of the account closes on that day or
   * later, whose closing balance then wins.
   * @param tenantId - The household.
   * @param accountId - The account.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The balance, or undefined when none is known.
   */
  async latestBalance(
    tenantId: string,
    accountId: string,
    executor: DbExecutor = db
  ): Promise<KnownBalance | undefined> {
    const [line] = await executor.execute<{ balanceMinor: string; asOf: string }>(sql`
      select balance_minor::text as "balanceMinor", posted_on::text as "asOf"
      from finance_transactions
      where tenant_id = ${tenantId} and account_id = ${accountId} and balance_minor is not null
      order by posted_on desc, id desc
      limit 1`)
    const [closing] = await executor.execute<{ balanceMinor: string; asOf: string }>(sql`
      select (summary->>'closing_minor') as "balanceMinor", period_end::text as "asOf"
      from finance_statements
      where tenant_id = ${tenantId} and account_id = ${accountId}
        and status in ('imported', 'needs_review')
        and period_end is not null
        and jsonb_typeof(summary->'closing_minor') = 'number'
      order by period_end desc, id desc
      limit 1`)
    const chosen =
      closing !== undefined && (line === undefined || closing.asOf >= line.asOf) ? closing : line
    if (chosen === undefined) return undefined
    return { balanceMinor: Number(chosen.balanceMinor), asOf: chosen.asOf }
  }
}
