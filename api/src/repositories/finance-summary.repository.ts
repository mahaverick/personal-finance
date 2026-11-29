/**
 * @file The household summary, computed in one SQL statement over the
 * household's transactions on live accounts in a date range. Each line
 * counts towards spending (a debit, less a refund credit) or income (any
 * other credit), never both, and a line flagged `transfer` or
 * `card_payment` counts towards neither. Every figure is whole paise, read
 * back through JSON so none arrives as a string.
 *
 * A category a person chose overrides the flags, by its kind: a `transfer`
 * category counts nowhere, a `spend` category makes a debit spending (a
 * credit still reduces it only as a refund), and an `income` category makes
 * a credit income. A transfer-kind category therefore never shows as a
 * spending bar, since only a transfer-flagged line takes one otherwise.
 */
import { sql } from 'drizzle-orm'
import { db, type DbExecutor } from '@/services/database.service'

/**
 * The most merchants the summary lists.
 */
const TOP_MERCHANTS = 10

/**
 * Spending in one category; a null category is the uncategorised lines.
 */
interface CategorySpend {
  categoryId: string | null
  name: string | null
  amountMinor: number
}

/**
 * Spending and income of one person; a null person is the joint lines.
 */
interface MemberTotals {
  memberId: string | null
  name: string | null
  spendMinor: number
  incomeMinor: number
}

/**
 * Spending and income on one account.
 */
interface AccountTotals {
  accountId: string
  name: string
  kind: string
  spendMinor: number
  incomeMinor: number
}

/**
 * Spending and income in one calendar month, `YYYY-MM`.
 */
interface MonthTotals {
  month: string
  spendMinor: number
  incomeMinor: number
}

/**
 * Spending at one merchant and the number of purchases.
 */
interface MerchantSpend {
  merchant: string
  amountMinor: number
  count: number
}

/**
 * The household summary for a range.
 */
export interface SummaryFigures {
  incomeMinor: number
  spendMinor: number
  interestAndFeesMinor: number
  byCategory: CategorySpend[]
  byMember: MemberTotals[]
  byAccount: AccountTotals[]
  byMonth: MonthTotals[]
  topMerchants: MerchantSpend[]
}

/**
 * Query access to the household summary.
 */
export class FinanceSummaryRepository {
  /**
   * The summary of the household's lines on live accounts posted from `from`
   * to `to`, both inclusive. `interestAndFeesMinor` is the debits flagged
   * `interest` or `fee`, which spending also counts. A category a person chose
   * decides the bucket; a transfer-kind category decides it however it was set,
   * since only a person's rule puts one on a line matching never flagged.
   * @param tenantId - The household.
   * @param from - The first day, `YYYY-MM-DD`.
   * @param to - The last day, `YYYY-MM-DD`.
   * @param executor - Where to run the query. Defaults to the pool.
   * @returns The figures.
   */
  async summarise(
    tenantId: string,
    from: string,
    to: string,
    executor: DbExecutor = db
  ): Promise<SummaryFigures> {
    const [row] = await executor.execute<{ summary: SummaryFigures }>(sql`
      with base as (
        select t.account_id, t.member_id, t.category_id, t.merchant, t.posted_on, t.direction,
          t.amount_minor, t.flags,
          case when t.category_source = 'user' or c.kind = 'transfer' then c.kind end as user_kind
        from finance_transactions t
        join finance_accounts a
          on a.tenant_id = t.tenant_id and a.id = t.account_id and a.deleted_at is null
        left join finance_categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = ${tenantId}
          and t.posted_on between ${from}::date and ${to}::date
      ),
      bucketed as (
        select *,
          case
            when user_kind = 'transfer' then 0
            when user_kind = 'spend' and direction = 'debit' then amount_minor
            when user_kind = 'spend' and 'refund' = any(flags) then -amount_minor
            when user_kind = 'spend' then 0
            when user_kind = 'income' and direction = 'credit' then 0
            when flags && array['transfer', 'card_payment']::text[] then 0
            when direction = 'debit' then amount_minor
            when 'refund' = any(flags) then -amount_minor
            else 0
          end as spend,
          case
            when user_kind = 'transfer' then 0
            when user_kind = 'income' and direction = 'credit' then amount_minor
            when direction = 'credit'
              and not (flags && array['transfer', 'card_payment', 'refund']::text[])
              then amount_minor
            else 0
          end as income
        from base
      ),
      lines as (
        select *,
          case
            when direction = 'debit' and flags && array['interest', 'fee']::text[] then spend
            else 0
          end as charges
        from bucketed
      ),
      counted as (
        select * from lines where spend <> 0 or income <> 0
      )
      select jsonb_build_object(
        'incomeMinor', (select coalesce(sum(income), 0) from counted),
        'spendMinor', (select coalesce(sum(spend), 0) from counted),
        'interestAndFeesMinor', (select coalesce(sum(charges), 0) from lines),
        'byCategory', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'categoryId', g.category_id, 'name', c.name, 'amountMinor', g.amount
          ) order by g.amount desc, c.name nulls last), '[]'::jsonb)
          from (
            select category_id, sum(spend) as amount from counted
            where spend <> 0 group by category_id
          ) g
          left join finance_categories c on c.tenant_id = ${tenantId} and c.id = g.category_id
        ),
        'byMember', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'memberId', g.member_id, 'name', m.display_name,
            'spendMinor', g.spend, 'incomeMinor', g.income
          ) order by g.spend desc, m.display_name nulls last), '[]'::jsonb)
          from (
            select member_id, sum(spend) as spend, sum(income) as income from counted
            group by member_id
          ) g
          left join finance_members m on m.tenant_id = ${tenantId} and m.id = g.member_id
        ),
        'byAccount', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'accountId', g.account_id, 'name', a.name, 'kind', a.kind,
            'spendMinor', g.spend, 'incomeMinor', g.income
          ) order by g.spend desc, a.name, a.id), '[]'::jsonb)
          from (
            select account_id, sum(spend) as spend, sum(income) as income from counted
            group by account_id
          ) g
          join finance_accounts a on a.tenant_id = ${tenantId} and a.id = g.account_id
        ),
        'byMonth', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'month', g.month, 'spendMinor', g.spend, 'incomeMinor', g.income
          ) order by g.month), '[]'::jsonb)
          from (
            select to_char(posted_on, 'YYYY-MM') as month, sum(spend) as spend,
                   sum(income) as income
            from counted group by 1
          ) g
        ),
        'topMerchants', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'merchant', g.merchant, 'amountMinor', g.amount, 'count', g.purchases
          ) order by g.amount desc, g.merchant), '[]'::jsonb)
          from (
            select merchant, sum(spend) as amount,
                   count(*) filter (where direction = 'debit') as purchases
            from counted where spend <> 0
            group by merchant
            order by sum(spend) desc, merchant
            limit ${TOP_MERCHANTS}
          ) g
        )
      ) as summary`)
    if (!row) throw new Error('The summary query returned no row')
    return row.summary
  }
}
