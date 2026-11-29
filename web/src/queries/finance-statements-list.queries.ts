/**
 * @file The statements list's URL contract, apart from its queries and
 * writes: the route's `validateSearch` reads it, so it is in the first-visit
 * chunk and the queries module stays out of it.
 */
import { FINANCE_STATEMENT_STATUSES } from '@/constants/finance'
import { analyticsKey } from '@/observability/telemetry'
import { defineList, idFilter, listFilter } from '@/schemas/list.schemas'

/** Newest upload first, filtered by account and status. */
export const statementsList = defineList({
  sorts: ['-created', 'created'],
  filters: { accountId: idFilter(), status: listFilter(FINANCE_STATEMENT_STATUSES) },
  table: analyticsKey('statements'),
})
