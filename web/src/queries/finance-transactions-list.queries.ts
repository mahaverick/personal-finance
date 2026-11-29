/**
 * @file The transactions list's URL contract, apart from its queries: the
 * route's `validateSearch` reads it, so it is in the first-visit chunk and
 * the queries module stays out of it.
 */
import { analyticsKey } from '@/observability/telemetry'
import { booleanFilter, dayFilter, defineList, idFilter } from '@/schemas/list.schemas'

/** Newest posting first, filtered by period, account, person and category. */
export const transactionsList = defineList({
  sorts: ['-posted', 'posted'],
  filters: {
    from: dayFilter(),
    to: dayFilter(),
    accountId: idFilter(),
    memberId: idFilter(),
    categoryId: idFilter(),
    uncategorised: booleanFilter(),
  },
  table: analyticsKey('transactions'),
})
