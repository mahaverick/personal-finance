/**
 * @file The one definition of spending, shared by the household summary and
 * the budget and target progress queries. A line counts towards spending
 * (a debit, less a refund credit) unless it is flagged `transfer` or
 * `card_payment`; a category a person chose overrides the flags by its
 * kind: a `transfer` category counts nowhere, a `spend` category makes a
 * debit spending (a credit reduces it only as a refund), and an `income`
 * category makes a credit income. Only lines on live accounts count.
 */
import { sql, type SQL } from 'drizzle-orm'

/**
 * The household's lines on live accounts posted from `from` to `to`, with the
 * kind of any category a person chose (or a transfer-kind category) as
 * `user_kind`. A CTE body, for the summary to extend.
 * @param tenantId - The household.
 * @param from - The first day, `YYYY-MM-DD`.
 * @param to - The last day, `YYYY-MM-DD`.
 * @param extra - An optional further filter, starting with `and`.
 * @returns The select.
 */
export function baseLinesCte(tenantId: string, from: string, to: string, extra?: SQL): SQL {
  return sql`
    select t.id, t.account_id, t.member_id, t.category_id, t.merchant, t.posted_on, t.direction,
      t.amount_minor, t.flags,
      case when t.category_source = 'user' or c.kind = 'transfer' then c.kind end as user_kind
    from finance_transactions t
    join finance_accounts a
      on a.tenant_id = t.tenant_id and a.id = t.account_id and a.deleted_at is null
    left join finance_categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
    where t.tenant_id = ${tenantId}
      and t.posted_on between ${from}::date and ${to}::date
      ${extra ?? sql``}`
}

/**
 * The paise a line adds to spending (negative for a refund); reads the
 * columns of `baseLinesCte`.
 */
export const SPEND_EXPRESSION = sql`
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
  end`

/**
 * A CTE body selecting each line's spending in paise.
 * @param tenantId - The household.
 * @param from - The first day, `YYYY-MM-DD`.
 * @param to - The last day, `YYYY-MM-DD`.
 * @param extra - An optional further filter on the line (alias `t`, its account `a`), starting with `and`.
 * @returns The select of `id, account_id, member_id, category_id, posted_on, flags, spend`.
 */
export function spendLinesCte(tenantId: string, from: string, to: string, extra?: SQL): SQL {
  return sql`
    select id, account_id, member_id, category_id, posted_on, flags, ${SPEND_EXPRESSION} as spend
    from (${baseLinesCte(tenantId, from, to, extra)}) lines`
}
